import { existsSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import { createLogger, normalizePath, type Plugin, type ResolvedConfig } from "vite";
import {
  buildManifestFor,
  createSsrBundler,
  environmentsConfig,
  isInternal,
  loadRouteManifest,
  resolveBuildOptions,
  ROUTES_FILE,
  type BuildOptions,
  type ResolvedBuildOptions,
} from "./build.js";
import { DEV_CONSOLE_ID, devConsoleModule, goServerProxy, installBrowserLog, installDevEndpoints } from "./dev.js";
import { goTarget, installGoDev, resolveGoOptions, type SolidGoGoOptions } from "./go-dev.js";
import { createSolidGoLogger, formatEvent, resolveLogOptions, type SolidGoLogOptions } from "./logger.js";
import { serializeRouteManifest } from "./manifest.js";
import { scanRoutes, type ScannedRoutes } from "./routes.js";
import { writeRouteTypes } from "./typegen.js";

export {
  buildRouteManifest,
  serializeRouteManifest,
  type DataDescriptor,
  type JsonValue,
  type ParamRef,
  type ReadRouteModule,
  type RouteEntry,
  type RouteManifest,
  type RouteModuleExports,
} from "./manifest.js";
export {
  NOT_FOUND_ROUTE_ID,
  NOT_FOUND_ROUTE_PATH,
  routesFromFiles,
  scanRoutes,
  type ScanRoutesOptions,
  type ScannedRoute,
  type ScannedRoutes,
} from "./routes.js";
export {
  buildManifestFor,
  CLIENT_DIR,
  createSsrBundler,
  environmentsConfig,
  loadRouteManifest,
  resolveBuildOptions,
  ROUTES_FILE,
  SSR_FILE,
  type BuildOptions,
  type PresentEntries,
  type ResolvedBuildOptions,
  type SsrBundler,
} from "./build.js";
export {
  browserLogHandler,
  CLIENT_LOG_EVENT,
  codegenWatch,
  createCodegenRunner,
  DEV_CONSOLE_ID,
  devConsoleModule,
  globToRegExp,
  goServerProxy,
  installBrowserLog,
  installDevConsole,
  installDevEndpoints,
  SERVER_RESTARTED_EVENT,
  VITE_PATH_PREFIXES,
  type CodegenRunner,
  type CodegenRunnerOptions,
  type CodegenWatch,
  type DevConsoleEvent,
  type DevConsoleHot,
  type DevConsoleScope,
  type DevEndpoints,
  type DevEndpointsOptions,
  type RunCommand,
} from "./dev.js";
export {
  createGoDev,
  devUrlFor,
  goTarget,
  installGoDev,
  nodeGoDeps,
  resolveGoOptions,
  SERVER_BINARY,
  STOP_TIMEOUT,
  type GoCommand,
  type GoDev,
  type GoDevDeps,
  type GoDevOptions,
  type GoProcess,
  type ResolvedGoOptions,
  type RunResult,
  type SolidGoGoOptions,
} from "./go-dev.js";
export {
  ASSET_PREFIXES,
  BROWSER_LOG_LIMIT,
  createSolidGoLogger,
  formatBrowserLog,
  formatGoLine,
  formatMs,
  formatDone,
  formatEvent,
  formatRequest,
  formatViteMessage,
  isNoise,
  resolveLogOptions,
  type BrowserLogLevel,
  type BrowserLogPayload,
  type GoLogLine,
  type LogMark,
  type LogSource,
  type LogTimings,
  type ResolvedLogOptions,
  type SolidGoLogOptions,
} from "./logger.js";
export { generateRouteTypes, writeRouteTypes, type GeneratedFile, type TypegenOptions, type WriteRouteTypesResult } from "./typegen.js";

/** Settings for the SolidGo Vite plugin. */
export interface SolidGoPluginOptions extends BuildOptions {
  /** The folder of file routes, relative to the Vite root. Defaults to `src/routes`. */
  readonly routesDir?: string;
  /** Where generated route types go, relative to the Vite root. Defaults to `.solidgo`. */
  readonly generatedDir?: string;
  /**
   * Runs the Go server from `vite`. The dev server runs `solidgo gen`, builds
   * the Go package and starts it with `SOLIDGO_DEV` pointing at Vite, then
   * does it again when a `.go` file changes. Every request Vite doesn't serve
   * itself (pages, `/_data`, your API) is proxied to Go, so the app is opened
   * on Vite's port. Set `external`, or `SOLIDGO_GO_SERVER`, to run Go
   * yourself. Off unless set, or unless `SOLIDGO_GO_SERVER` is.
   */
  readonly go?: SolidGoGoOptions;
  /**
   * What the dev server prints: request timing detail
   * (`SOLIDGO_LOG_TIMINGS` wins over it), whether asset requests show, and
   * whether the browser's console is forwarded to the terminal.
   */
  readonly log?: SolidGoLogOptions;
}

/** The options with every default filled in. */
export interface ResolvedSolidGoOptions {
  readonly routesDir: string;
  readonly generatedDir: string;
}

/** What the plugin exposes on `api` to other plugins. */
export interface SolidGoPluginApi extends ResolvedSolidGoOptions {
  /** The routes `buildStart` scanned, or undefined before it runs or when the routes folder doesn't exist. */
  readonly routes: () => ScannedRoutes | undefined;
  /** Where the client and server builds read from and write to. */
  readonly build: ResolvedBuildOptions;
}

/** Fills in the defaults for any option left out. */
export function resolveOptions(options: SolidGoPluginOptions = {}): ResolvedSolidGoOptions {
  return {
    routesDir: options.routesDir ?? "src/routes",
    generatedDir: options.generatedDir ?? ".solidgo",
  };
}

/**
 * The SolidGo Vite plugin. On `buildStart` it scans the routes folder, if
 * there is one, fails the build on a route conflict, and writes route types
 * to `generatedDir`. The dev server writes them again when a file or folder
 * under the routes folder is added or removed. Other plugins read the scan
 * through `api.routes()`.
 *
 * When `ssrEntry` exists, `vite build` builds two environments: the browser
 * build in `<outDir>/client/` and `<outDir>/ssr.js` for quickjs-ng, along with
 * `<outDir>/routes.json`. The dev server serves the same two files, live, at
 * `/__solidgo/routes.json` and `/__solidgo/ssr.js`, and takes
 * `POST /__solidgo/server-ready` from Go.
 */
export function solidgo(options: SolidGoPluginOptions = {}): Plugin<SolidGoPluginApi> {
  const resolved = resolveOptions(options);
  const build = resolveBuildOptions(options);
  let root = ".";
  let scanned: ScannedRoutes | undefined;
  // Whether this app has a server entry, and so an ssr build for QuickJS.
  let quickjs = false;
  // The browser console forwarding mode, or false outside `vite` dev.
  let devConsole: true | "errors" | false = false;
  const devConsoleId = `\0${DEV_CONSOLE_ID}`;
  const goEnabled = (): boolean => options.go !== undefined || Boolean(process.env.SOLIDGO_GO_SERVER);
  const scan = (): ScannedRoutes | undefined =>
    existsSync(resolve(root, resolved.routesDir)) ? scanRoutes(resolved.routesDir, { root }) : undefined;
  return {
    name: "lunarhue:solidgo",
    enforce: "pre",
    api: { ...resolved, build, routes: () => scanned },
    config(config, env) {
      const base = resolve(config.root ?? ".");
      devConsole = env.command === "serve" ? resolveLogOptions(options.log).browser : false;
      const entries = { client: existsSync(resolve(base, build.clientEntry)), ssr: existsSync(resolve(base, build.ssrEntry)) };
      quickjs = entries.ssr;
      return {
        environments: environmentsConfig(build, entries),
        // Building the app, not one environment, is what makes `vite build` write ssr.js too.
        ...(entries.ssr ? { builder: {} } : {}),
        // Drops Vite chatter the plugin causes and restyles Vite's lines to match the Go log; an app's own logger stays as it is.
        ...(config.customLogger === undefined
          ? {
              customLogger: createSolidGoLogger(
                createLogger(config.logLevel, config.clearScreen === undefined ? {} : { allowClearScreen: config.clearScreen }),
                resolveLogOptions(options.log),
              ),
            }
          : {}),
        ...(goEnabled() && env.command === "serve" ? { server: { proxy: goServerProxy(goTarget(resolveGoOptions(base, options.go))) } } : {}),
      };
    },
    configResolved(config) {
      root = config.root;
    },
    async resolveId(id, importer) {
      if (id === DEV_CONSOLE_ID) return devConsole === false ? undefined : devConsoleId;
      // Vite turns Node built-ins into imports the IIFE expects as globals.
      // QuickJS has none of them, so fail the build instead, unless a package
      // of that name is installed.
      if (!quickjs || this.environment.name !== "ssr" || this.environment.mode !== "build") return undefined;
      if (!isBuiltin(id)) return undefined;
      const found = id.startsWith("node:") ? null : await this.resolve(id, importer, { skipSelf: true });
      if (found !== null && !found.external) return found;
      const from = importer === undefined ? "" : ` from ${relative(root, importer)}`;
      return this.error(`solidgo: the server bundle imports the Node built-in "${id}"${from}, which QuickJS doesn't have.`);
    },
    load(id) {
      return id === devConsoleId && devConsole !== false ? devConsoleModule(devConsole) : undefined;
    },
    // The dev console rides on the client entry, so it reaches pages Go
    // renders too. Builds never add it. The import goes on the first line,
    // without a newline, so the entry's line numbers stay right.
    transform(code, id) {
      const config = this.environment.config;
      if (devConsole === false || config.consumer !== "client" || isInternal(config)) return undefined;
      if (id.split("?")[0] !== normalizePath(resolve(root, build.clientEntry))) return undefined;
      return { code: `import ${JSON.stringify(DEV_CONSOLE_ID)};${code}`, map: null };
    },
    buildStart() {
      scanned = scan();
      if (scanned !== undefined) writeRouteTypes(root, scanned, resolved);
    },
    // The ssr build drops emitted assets, so routes.json is written here
    // rather than emitted.
    async writeBundle(output) {
      const config: ResolvedConfig = this.environment.config;
      if (!quickjs || this.environment.name !== "ssr" || isInternal(config)) return;
      const manifest = await buildManifestFor(config, scanned);
      writeFileSync(resolve(output.dir ?? config.build.outDir, ROUTES_FILE), serializeRouteManifest(manifest));
    },
    configureServer(server) {
      if (isInternal(server.config)) return;
      const routesDir = resolve(root, resolved.routesDir);
      const logOptions = resolveLogOptions(options.log);
      const update = (file: string): void => {
        const rel = relative(routesDir, file);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;
        try {
          scanned = scanRoutes(resolved.routesDir, { root });
          writeRouteTypes(root, scanned, resolved);
        } catch (error) {
          server.config.logger.error(formatEvent("vite", "✗", error instanceof Error ? error.message : String(error), logOptions));
        }
      };
      server.watcher.on("add", update).on("unlink", update).on("addDir", update).on("unlinkDir", update);
      const bundler = createSsrBundler(server.config);
      installDevEndpoints(server, {
        ssrEntry: build.ssrEntry,
        ignore: [resolved.generatedDir, build.outDir],
        // Read the folder again here so a request before buildStart still sees the routes.
        manifest: () => loadRouteManifest(server, (scanned ??= scan())),
        bundle: bundler.bundle,
      });
      if (logOptions.browser !== false) installBrowserLog(server, logOptions);
      if (goEnabled()) installGoDev(server, resolveGoOptions(root, options.go), undefined, logOptions);
    },
  };
}

export default solidgo;
