import { existsSync, writeFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { isAbsolute, relative, resolve } from "node:path";
import type { Plugin, ResolvedConfig } from "vite";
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
import { goServerProxy, installCodegen, installDevEndpoints, type CodegenOptions } from "./dev.js";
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
  codegenWatch,
  createCodegenRunner,
  globToRegExp,
  goServerProxy,
  installCodegen,
  installDevEndpoints,
  SERVER_RESTARTED_EVENT,
  VITE_PATH_PREFIXES,
  type CodegenOptions,
  type CodegenRunner,
  type CodegenRunnerOptions,
  type CodegenWatch,
  type DevEndpoints,
  type DevEndpointsOptions,
  type RunCommand,
} from "./dev.js";
export { generateRouteTypes, writeRouteTypes, type GeneratedFile, type TypegenOptions, type WriteRouteTypesResult } from "./typegen.js";

/** Settings for the SolidGo Vite plugin. */
export interface SolidGoPluginOptions extends BuildOptions {
  /** The folder of file routes, relative to the Vite root. Defaults to `src/routes`. */
  readonly routesDir?: string;
  /** Where generated route types go, relative to the Vite root. Defaults to `.solidgo`. */
  readonly generatedDir?: string;
  /**
   * Runs Go codegen from the dev server: once when it starts, then whenever
   * a watched Go file changes. Off unless set. Useful when you run plain
   * `vite` next to your own Go runner instead of `solidgo dev`.
   */
  readonly codegen?: CodegenOptions;
  /**
   * Puts Vite in front of Go in dev: every request Vite doesn't serve itself
   * (pages, `/_data`, your API) is proxied to the Go server at this URL, for
   * example `http://127.0.0.1:8080`, and the app is opened on Vite's port.
   * Unset, Go is in front and proxies Vite's paths instead. Either way, run
   * Go with `SOLIDGO_DEV` pointing at Vite.
   */
  readonly goServer?: string;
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
  const scan = (): ScannedRoutes | undefined =>
    existsSync(resolve(root, resolved.routesDir)) ? scanRoutes(resolved.routesDir, { root }) : undefined;
  return {
    name: "lunarhue:solidgo",
    enforce: "pre",
    api: { ...resolved, build, routes: () => scanned },
    config(config, env) {
      const base = resolve(config.root ?? ".");
      const entries = { client: existsSync(resolve(base, build.clientEntry)), ssr: existsSync(resolve(base, build.ssrEntry)) };
      quickjs = entries.ssr;
      return {
        environments: environmentsConfig(build, entries),
        // Building the app, not one environment, is what makes `vite build` write ssr.js too.
        ...(entries.ssr ? { builder: {} } : {}),
        ...(options.goServer !== undefined && env.command === "serve" ? { server: { proxy: goServerProxy(options.goServer) } } : {}),
      };
    },
    configResolved(config) {
      root = config.root;
    },
    async resolveId(id, importer) {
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
      const update = (file: string): void => {
        const rel = relative(routesDir, file);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;
        try {
          scanned = scanRoutes(resolved.routesDir, { root });
          writeRouteTypes(root, scanned, resolved);
        } catch (error) {
          server.config.logger.error(error instanceof Error ? error.message : String(error));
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
      if (options.codegen !== undefined) installCodegen(server, options.codegen);
    },
  };
}

export default solidgo;
