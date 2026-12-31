import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import { dirname, isAbsolute, posix, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createLogger, normalizePath, type Plugin, type ResolvedConfig, type ViteBuilder } from "vite";
import {
  buildManifestFor,
  CLIENT_DIR,
  createSsrBundler,
  devBundleRoutes,
  environmentsConfig,
  isDevBundle,
  isInternal,
  loadRouteManifest,
  resolveBuildOptions,
  ROUTES_FILE,
  ssrMinify,
  type AppEntries,
  type BuildOptions,
  type ResolvedBuildOptions,
} from "./build.js";
import {
  clientImportError,
  clientModuleMarker,
  clientModulesIn,
  mayCross,
  moduleSide,
  serverImportError,
  stripClientOnlyLoaders,
  stripDocument,
} from "./boundaries.js";
import { isClientComponent, rewriteClientImports, type ClientImporter, type UnsupportedClientImport } from "./client-imports.js";
import { writeClientTypes } from "./client-types.js";
import { documentFiles, type DocumentFiles } from "./document-files.js";
import { rememberBuilder, withServerResolve, type Resolve } from "./document-resolver.js";
import {
  DEV_CONSOLE_ID,
  DEV_STYLES_ID,
  devConsoleModule,
  devOptimizeDeps,
  devStylesModule,
  goServerProxy,
  installBrowserLog,
  installDevEndpoints,
  isStylesheet,
  loadDevAsset,
  servesModule,
  type ModuleRequest,
} from "./dev.js";
import { goTarget, installGoDev, resolveGoOptions, type GoGoSolidOptions } from "./go-dev.js";
import { hashedAssets } from "./hashed-assets.js";
import { createGoSolidLogger, formatEvent, resolveLogOptions, type GoSolidLogOptions } from "./logger.js";
import { serializeRouteManifest } from "./manifest.js";
import { scanRoutes, scopeRoutes, type ScannedRoutes } from "./routes.js";
import { findSsrGlobalReads, type SsrGlobalsMode } from "./ssr-globals.js";
import { writeRouteTypes } from "./typegen.js";
import {
  ASSETS_ID,
  assetsModule,
  buildAssets,
  clientComponentFile,
  clientComponentId,
  clientComponentModule,
  devAssets,
  devAssetsModule,
  devStyles,
  devUrl,
  ENTRY_CLIENT_ID,
  ENTRY_SERVER_ID,
  entryClientModule,
  entryServerModule,
  fillDevAssets,
  INTL_ID,
  intlModule,
  readManifest,
  ROUTES_ID,
  routesModule,
  VIRTUAL_IDS,
  type AppModules,
  type DevStyleGraph,
  type IntlVirtualInput,
} from "./virtual.js";

// The public entry: the plugin, its options, and the route scanner, manifest
// and typegen helpers for tools that work without a Vite build. Everything
// else in this package is plugin plumbing that tests import from its module.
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
export { scanRoutes, type ScanRoutesOptions, type ScannedRoute, type ScannedRoutes } from "./routes.js";
export type { BuildOptions, ResolvedBuildOptions } from "./build.js";
export type { GoGenOptions, GoGoSolidOptions } from "./go-dev.js";
export type { GoSolidLogOptions } from "./logger.js";
export type { SsrGlobalsMode } from "./ssr-globals.js";
export { generateRouteTypes, writeRouteTypes, type GeneratedFile, type TypegenOptions, type WriteRouteTypesResult } from "./typegen.js";

// Stylesheets the dev ssr.js bundles for each Vite root imported with a
// query, such as ?inline or ?raw, so a bundle holds their text and an edit to
// one needs a new bundle. Kept per set of routes the bundle was built for,
// the last build of each. The builder that makes ssr.js may load its own copy
// of the plugin from the config file, so this lives outside any one copy.
const inlinedStyles = new Map<string, Map<string, Set<string>>>();
const isInlined = (root: string, file: string): boolean => [...(inlinedStyles.get(root)?.values() ?? [])].some((files) => files.has(file));

/** Optional ECMA-402 constructors beyond the default core set. */
export type GoSolidIntlExtra = "ListFormat" | "RelativeTimeFormat" | "DisplayNames";

/** Opt-in `Intl` polyfill configuration for QuickJS SSR (requires `@lunarhue/gosolid-intl`). */
export interface GoSolidIntlOptions {
  /** BCP 47 locales whose CLDR data is bundled into `ssr.js`, e.g. `["en", "de"]`. */
  readonly locales: readonly string[];
  /** Default locale when callers omit one. Defaults to `locales[0]`. */
  readonly defaultLocale?: string;
  /**
   * Time zone data for SSR. `"golden"` (default) has 247 zones and leaves out
   * some real ones, such as `Europe/Kyiv` and `America/Argentina/Buenos_Aires`,
   * which throw a `RangeError`. `"all"` has every IANA zone. `false` has UTC
   * and fixed offsets only.
   */
  readonly timeZones?: "golden" | "all" | false;
  /**
   * Default IANA time zone for `Intl.DateTimeFormat` and `toLocaleString()`
   * during SSR only. Browsers keep the visitor's own zone, and `Date` methods
   * such as `getHours()` don't change. `timeZones` must have its data, or the
   * build fails. Defaults to `"UTC"`.
   */
  readonly defaultTimeZone?: string;
  /** Optional extra `Intl` constructors to include. */
  readonly extras?: readonly GoSolidIntlExtra[];
}

/** Settings for the GoSolid Vite plugin. */
export interface GoSolidPluginOptions extends BuildOptions {
  /** The folder of file routes, relative to the Vite root. Defaults to `src/routes`. */
  readonly routesDir?: string;
  /** Where generated route types go, relative to the Vite root. Defaults to `.gosolid`. */
  readonly generatedDir?: string;
  /**
   * Turns a default import of a `*.client.tsx` component into a
   * `clientOnly()` component, in modules that run on both sides, and writes a
   * `*.d.client.ts` file beside each one so TypeScript knows its `fallback`
   * and `preload`. On by default. When `false`, such an import fails the
   * server bundle (`GS101`), and `clientOnly()` is written by hand.
   */
  readonly clientBoundaries?: boolean;
  /**
   * Opt-in ECMA-402 `Intl` polyfill for QuickJS SSR, powered by
   * `@lunarhue/gosolid-intl`. Bundled into `ssr.js` only.
   */
  readonly intl?: GoSolidIntlOptions;
  /**
   * Static check for unguarded browser global reads in SSR modules (`GS104`):
   * module top-level scope and the first callback of Solid 2 `createEffect`,
   * `createRenderEffect`, or `createMemo`. Defaults to `"warn"`.
   */
  readonly ssrGlobals?: SsrGlobalsMode;
  /**
   * Runs the Go server from `vite`. The dev server runs `gosolid gen`, builds
   * the Go package and starts it with `GOSOLID_DEV` pointing at Vite, then
   * does it again when a `.go` file changes. Every request Vite doesn't serve
   * itself (pages, `/_data`, your API) is proxied to Go, so the app is opened
   * on Vite's port. Set `external`, or `GOSOLID_GO_SERVER`, to run Go
   * yourself. Off unless set, or unless `GOSOLID_GO_SERVER` is.
   */
  readonly go?: GoGoSolidOptions;
  /**
   * Hydrate the whole document instead of `<div id="app">`. The root
   * layout, `src/routes/layout.tsx`, then renders `<html>`, `<head>` with
   * `<Head />` and `<body>` with `<Scripts />` itself, both from
   * `@lunarhue/gosolid/router`, and its `Document` goes unused. A browser
   * extension that adds nodes to the page can then break hydration, so
   * leave it off unless `<html>` or `<body>` needs reactive attributes.
   * Off by default.
   */
  readonly unsafeHydrateDocument?: boolean;
  /**
   * What the dev server prints: request timing detail
   * (`GOSOLID_LOG_TIMINGS` wins over it), whether asset requests show, and
   * whether the browser's console is forwarded to the terminal.
   */
  readonly log?: GoSolidLogOptions;
}

/** The options with every default filled in. */
export interface ResolvedGoSolidOptions {
  readonly routesDir: string;
  readonly generatedDir: string;
}

/** What the plugin exposes on `api` to other plugins. */
export interface GoSolidPluginApi extends ResolvedGoSolidOptions {
  /** The routes `buildStart` scanned, or undefined before it runs or when the routes folder doesn't exist. */
  readonly routes: () => ScannedRoutes | undefined;
  /** Where the client and server builds read from and write to. */
  readonly build: ResolvedBuildOptions;
}

/** Fills in the defaults for any option left out. */
export function resolveOptions(options: GoSolidPluginOptions = {}): ResolvedGoSolidOptions {
  return {
    routesDir: options.routesDir ?? "src/routes",
    generatedDir: options.generatedDir ?? ".gosolid",
  };
}

// Builds the client, then the server bundle, which reads the client's
// manifest. Another plugin, such as Solid's, may have built one already.
async function buildApp(builder: ViteBuilder): Promise<void> {
  const { client, ssr, ...rest } = builder.environments;
  for (const environment of [client, ssr, ...Object.values(rest)]) {
    if (environment !== undefined && !environment.isBuilt) await builder.build(environment);
  }
}

/**
 * The GoSolid Vite plugin. On `buildStart` it scans the routes folder, if
 * there is one, fails the build on a route conflict, and writes route types
 * to `generatedDir`. The dev server writes them again when a file or folder
 * under the routes folder is added or removed. Other plugins read the scan
 * through `api.routes()`.
 *
 * It serves `virtual:gosolid/routes`, the route table, and
 * `virtual:gosolid/assets`, the URLs of the client build. While the routes
 * folder exists, an app without `src/entry-client.tsx` or
 * `src/entry-server.tsx` gets `virtual:gosolid/entry-client.tsx` and
 * `virtual:gosolid/entry-server.tsx` instead. Both render the routes under
 * the root layout, `src/routes/layout.tsx`, and the server entry renders
 * its `Document` around them, which the browser build drops. `vite build`
 * then builds `/_client/` as its base unless the config sets one.
 *
 * With a server entry, `vite build` builds the browser build in
 * `<outDir>/client/` first, then `<outDir>/ssr.js` for quickjs-ng, which
 * links the hashed files the client build wrote, along with
 * `<outDir>/routes.json`. The dev server serves the same two files, live, at
 * `/__gosolid/routes.json` and `/__gosolid/ssr.js`, and takes
 * `POST /__gosolid/server-ready` from Go.
 */
export function gosolid(options: GoSolidPluginOptions = {}): Plugin<GoSolidPluginApi> {
  const resolved = resolveOptions(options);
  const build = resolveBuildOptions(options);
  let root = ".";
  let scanned: ScannedRoutes | undefined;
  // The routes buildStart last wrote types for.
  let typedRoutes: string | undefined;
  // Whether buildStart wrote the *.d.client.ts files yet.
  let typedClients = false;
  // The module each environment builds from. An ssr entry means a server
  // bundle for QuickJS.
  let entries: AppEntries = {};
  // Whether the build serves the dev server: `vite` itself, or the ssr.js it bundles.
  let dev = false;
  // The browser console forwarding mode, or false outside `vite` dev.
  let devConsole: true | "errors" | false = false;
  const devConsoleId = `\0${DEV_CONSOLE_ID}`;
  // Whether this is `vite` itself, which links stylesheets as ?direct until Vite injects them.
  let serving = false;
  const devStylesId = `\0${DEV_STYLES_ID}`;
  // Whether the dev server, once it exists, serves a file of the app itself.
  let serves: ((req: ModuleRequest) => boolean) | undefined;
  // What the root layout's Document needs from the browser build, found in its buildStart.
  let documentImports: DocumentFiles["imports"] = new Map();
  const documentIds = new Set<string>();
  const keptModules = new Set<string>();
  // The module whose imports that search is resolving with the browser's
  // plugins. It only looks for files, so a server-only module there is no
  // mistake, even when an alias or another plugin resolves the import through
  // this one again.
  let searching: string | undefined;
  const goEnabled = (): boolean => options.go !== undefined || Boolean(process.env.GOSOLID_GO_SERVER);
  const scan = (): ScannedRoutes | undefined =>
    existsSync(resolve(root, resolved.routesDir)) ? scanRoutes(resolved.routesDir, { root }) : undefined;
  const modulePath = (module: string): string => normalizePath(resolve(root, module));
  const rootLayout = (): string | undefined => {
    const layout = (scanned ??= scan())?.layout;
    return layout === undefined ? undefined : modulePath(layout);
  };
  const appModules = (): AppModules => ({ layout: rootLayout(), unsafeHydrateDocument: options.unsafeHydrateDocument === true });
  // GoSolid 0.1's root.tsx and app.tsx, beside the routes folder: src/ by default.
  const legacyFiles = (): string[] =>
    ["root", "app"].map((name) => resolve(root, dirname(resolved.routesDir), `${name}.tsx`)).filter((file) => existsSync(file));
  // The generated entries render the root layout, so they can't render a
  // leftover root.tsx or app.tsx, and a whole document needs a root layout.
  const checkAppFiles = (): void => {
    const [legacy] = legacyFiles();
    if (legacy !== undefined) {
      throw new Error(
        `gosolid[GS413]: ${shortPath(legacy)} is no longer read. Move what it renders into src/routes/layout.tsx: providers, CSS imports and secondary <RouterView>s go in its default export around {props.children}, and a custom <html> goes in export function Document(props: DocumentProps).`,
      );
    }
    if (options.unsafeHydrateDocument === true && rootLayout() === undefined) {
      throw new Error(`gosolid[GS414]: unsafeHydrateDocument needs a root layout, ${resolved.routesDir}/layout.tsx, whose default export renders <html>.`);
    }
  };
  // Modules that only run in QuickJS, besides *.server.ts(x).
  const serverOnly = (): string[] => [modulePath(build.ssrEntry)];
  const isServerOnly = (id: string): boolean => {
    const file = id.split("?")[0] ?? id;
    return moduleSide(file) === "server" || serverOnly().includes(file);
  };
  const shortPath = (file: string): string => normalizePath(relative(root, file));
  // In dev, who imported each *.client module the server resolved, for load's error.
  const clientImporters = new Map<string, { readonly from: string; readonly unsupported: UnsupportedClientImport | undefined }>();
  // Without a server bundle there is nothing to keep browser code out of.
  const hasBoundaries = (): boolean => options.clientBoundaries !== false && entries.ssr !== undefined;
  // Per module, the imports of *.client.tsx that couldn't become boundaries, by specifier.
  const unsupportedImports = new Map<string, ReadonlyMap<string, UnsupportedClientImport>>();
  // Where a module of the app runs, which decides what its *.client.tsx
  // imports become, or undefined for one that only runs on the server.
  const importerKind = (file: string): ClientImporter | undefined => {
    if (moduleSide(file) === "client" || file === modulePath(build.clientEntry)) return "browser";
    return moduleSide(file) === "server" || serverOnly().includes(file) ? undefined : "universal";
  };
  const writeBoundaryTypes = (): void => {
    writeClientTypes(root, { routesDir: resolved.routesDir, outDir: build.outDir, enabled: hasBoundaries() });
  };
  // What the client entry imports first in dev.
  const devImports = (): string[] => [...(serving ? [DEV_STYLES_ID] : []), ...(devConsole === false ? [] : [DEV_CONSOLE_ID])];
  // What the server entry imports first when opt-in SSR polyfills are enabled.
  const ssrImports = (): string[] => (options.intl === undefined ? [] : [INTL_ID]);
  const loadIntlVirtual = async (): Promise<string> => {
    if (options.intl === undefined) return "";
    const req = createRequire(resolve(root, "package.json"));
    let resolveEntry: string;
    try {
      resolveEntry = req.resolve("@lunarhue/gosolid-intl/resolve");
    } catch {
      try {
        resolveEntry = createRequire(import.meta.url).resolve("@lunarhue/gosolid-intl/resolve");
      } catch {
        throw new Error(
          'gosolid[GS416]: gosolid({ intl: ... }) requires "@lunarhue/gosolid-intl". Install it with `bun add @lunarhue/gosolid-intl`.',
        );
      }
    }
    const mod: unknown = await import(pathToFileURL(resolveEntry).href);
    const resolveFn =
      typeof mod === "object" && mod !== null && "resolveIntlModules" in mod && typeof mod.resolveIntlModules === "function"
        ? mod.resolveIntlModules
        : undefined;
    if (resolveFn === undefined) {
      throw new Error('gosolid[GS416]: "@lunarhue/gosolid-intl/resolve" does not export resolveIntlModules.');
    }
    const pkgReq = createRequire(resolveEntry);
    // resolveIntlModules returns ResolvedIntlModules matching IntlVirtualInput.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const resolvedIntl = Reflect.apply(resolveFn, undefined, [options.intl]) as IntlVirtualInput;
    return intlModule({
      ...resolvedIntl,
      coreSpecifier: pkgReq.resolve("@lunarhue/gosolid-intl/core"),
      extraSpecifiers: {
        ListFormat: pkgReq.resolve("@lunarhue/gosolid-intl/list-format"),
        RelativeTimeFormat: pkgReq.resolve("@lunarhue/gosolid-intl/relative-time-format"),
        DisplayNames: pkgReq.resolve("@lunarhue/gosolid-intl/display-names"),
      },
    });
  };
  const hashed = hashedAssets();
  const clientUrl = (): string =>
    entries.client === ENTRY_CLIENT_ID ? devUrl(ENTRY_CLIENT_ID) : `/${posix.normalize(normalizePath(entries.client ?? build.clientEntry))}`;
  return {
    name: "lunarhue:gosolid",
    enforce: "pre",
    api: { ...resolved, build, routes: () => scanned },
    config(config, env) {
      const base = resolve(config.root ?? ".");
      const devBundle = isDevBundle(config.plugins);
      dev = env.command === "serve" || devBundle;
      serving = env.command === "serve";
      devConsole = serving ? resolveLogOptions(options.log).browser : false;
      const routes = existsSync(resolve(base, resolved.routesDir));
      const pick = (file: string, virtual: string): string | undefined => (existsSync(resolve(base, file)) ? file : routes ? virtual : undefined);
      entries = { client: pick(build.clientEntry, ENTRY_CLIENT_ID), ssr: pick(build.ssrEntry, ENTRY_SERVER_ID) };
      const app = entries.client !== undefined || entries.ssr !== undefined;
      return {
        environments: environmentsConfig(build, entries, ssrMinify(config, env.command, devBundle), keptModules),
        // Building the app, not one environment, is what makes `vite build` write ssr.js too.
        ...(entries.ssr === undefined ? {} : { builder: { buildApp } }),
        ...(serving && routes
          ? {
              optimizeDeps: devOptimizeDeps(base, resolved.routesDir, entries.client === ENTRY_CLIENT_ID ? undefined : entries.client, [
                ...(config.optimizeDeps?.exclude ?? []),
                ...(config.environments?.client?.optimizeDeps?.exclude ?? []),
              ]),
            }
          : {}),
        // Go serves the client build at /_client/.
        ...(app && config.base === undefined && env.command === "build" && !devBundle ? { base: "/_client/" } : {}),
        // Vite bundles each worker by itself.
        ...(entries.client === undefined ? {} : { worker: { plugins: () => [hashed] } }),
        // Drops Vite chatter the plugin causes and restyles Vite's lines to match the Go log; an app's own logger stays as it is.
        ...(config.customLogger === undefined
          ? {
              customLogger: createGoSolidLogger(
                createLogger(config.logLevel, config.clearScreen === undefined ? {} : { allowClearScreen: config.clearScreen }),
                resolveLogOptions(options.log),
              ),
            }
          : {}),
        ...(goEnabled() && env.command === "serve" ? { server: { proxy: goServerProxy(goTarget(resolveGoOptions(base, options.go)), (req) => serves?.(req) === true) } } : {}),
      };
    },
    configEnvironment(name) {
      return name === "client" && entries.client !== undefined ? { build: { rolldownOptions: { plugins: [hashed] } } } : undefined;
    },
    configResolved(config) {
      root = config.root;
    },
    // Before the other plugins' hooks, since one may build an environment.
    buildApp: {
      order: "pre",
      async handler(builder) {
        rememberBuilder(builder);
      },
    },
    async resolveId(id, importer, importOptions) {
      if (id === DEV_CONSOLE_ID) return devConsole === false ? undefined : devConsoleId;
      if (id === DEV_STYLES_ID) return serving ? devStylesId : undefined;
      if (VIRTUAL_IDS.includes(id) || clientComponentFile(id) !== undefined) return `\0${id}`;
      // The files stripDocument() imports are the server's. Resolved again
      // here, the `browser` map of their package could replace them.
      if (documentIds.has(id) && importer !== undefined && importer === rootLayout()) return id;
      // A *.client module never reaches the server bundle, and a server-only
      // module never reaches the browser, in dev and in builds alike.
      const consumer = this.environment.config.consumer;
      if (importer !== undefined && mayCross(id, serverOnly())) {
        const found = await this.resolve(id, importer, { ...importOptions, skipSelf: true });
        if (found === null || found.external) return found;
        const file = found.id.split("?")[0] ?? found.id;
        const side = moduleSide(file) ?? (serverOnly().includes(file) ? "server" : undefined);
        const from = importer.startsWith("\0") ? importer.slice(1) : shortPath(importer);
        // A dynamic import may sit in an `if (!isServer)` branch the bundler
        // drops, so a build checks what is left of it in generateBundle. The
        // dev server doesn't say which kind of import it resolves, so there
        // load fails instead, once the server really imports the module.
        // What a *.client module imports only matters once that module is in,
        // and then the check has already failed on it.
        if (side === "client" && consumer === "server" && moduleSide(importer) !== "client") {
          const unsupported = isClientComponent(file) ? unsupportedImports.get(importer.split("?")[0] ?? importer)?.get(id) : undefined;
          if (this.environment.mode !== "build") clientImporters.set(file, { from, unsupported });
          else if (importOptions.kind !== "dynamic-import") return this.error(clientImportError(shortPath(file), from, unsupported));
        }
        // The dependency scan reads files as written, so it still sees what only
        // the root layout's Document imports. Leave the module out of the scan.
        if (side === "server" && consumer === "client" && "scan" in importOptions && importOptions.scan === true) return `\0gosolid:server-only`;
        if (side === "server" && consumer === "client" && importer !== searching) return this.error(serverImportError(shortPath(file), from));
        return found;
      }
      // Vite turns Node built-ins into imports the IIFE expects as globals.
      // QuickJS has none of them, so fail the build instead, unless a package
      // of that name is installed.
      if (entries.ssr === undefined || this.environment.name !== "ssr" || this.environment.mode !== "build") return undefined;
      if (!isBuiltin(id)) return undefined;
      const found = id.startsWith("node:") ? null : await this.resolve(id, importer, { skipSelf: true });
      if (found !== null && !found.external) return found;
      const from = importer === undefined ? "" : ` from ${relative(root, importer)}`;
      return this.error(`gosolid[GS103]: the server bundle imports the Node built-in "${id}"${from}, which QuickJS doesn't have.`);
    },
    async load(id) {
      if (id === devConsoleId) return devConsole === false ? undefined : devConsoleModule(devConsole);
      if (id === devStylesId) return serving ? devStylesModule(root, this.environment.config.base) : undefined;
      if (this.environment.config.consumer === "server" && this.environment.mode !== "build" && moduleSide(id) === "client") {
        const file = id.split("?")[0] ?? id;
        const importer = clientImporters.get(file);
        return this.error(clientImportError(shortPath(file), importer?.from, importer?.unsupported));
      }
      const config = this.environment.config;
      const client = config.consumer === "client";
      const building = this.environment.mode === "build";
      const component = clientComponentFile(id.slice(1));
      if (component !== undefined) return clientComponentModule(modulePath(component));
      switch (id.slice(1)) {
        case ROUTES_ID: {
          // Lazy in the browser, one chunk per module; static in the one-file
          // server bundle, which in dev may hold only the routes Go asked for.
          const routes = (scanned ??= scan()) ?? { routes: [] };
          return routesModule(client ? routes : scopeRoutes(routes, devBundleRoutes(config)), modulePath, client, routes);
        }
        case ASSETS_ID:
          // The dev server bundle's stylesheets are known once its chunk renders.
          if (dev) return client || !building ? assetsModule(devAssets(clientUrl(), undefined, config.base)) : devAssetsModule();
          return assetsModule(buildAssets(readManifest(resolve(root, build.outDir, CLIENT_DIR, ".vite/manifest.json")), config.base, (scanned ??= scan())));
        case ENTRY_CLIENT_ID:
          checkAppFiles();
          return entryClientModule(appModules(), client && !isInternal(config) ? devImports() : []);
        case ENTRY_SERVER_ID:
          checkAppFiles();
          return entryServerModule(appModules(), client ? [] : ssrImports());
        case INTL_ID:
          return client ? "" : loadIntlVirtual();
        default:
          return undefined;
      }
    },
    // In a module both sides run, a default import of a *.client.tsx
    // component becomes a clientOnly() one, which the browser's modules share, and
    // in a browser-only module it stays a static import with the same props. On the server, clientOnly()
    // loses its loader, so what it imports stays out of ssr.js. In the
    // browser, the root layout loses its Document. The dev stylesheet handoff and the dev console ride on the client entry,
    // so they reach pages Go renders too. Builds never add them. The imports
    // go on the first line, without a newline, so the entry's line numbers
    // stay right. The virtual entry imports them itself.
    async transform(code, id) {
      const config = this.environment.config;
      const cleanId = id.split("?")[0] ?? id;
      const isAppModule = !id.startsWith("\0") && !id.includes("/node_modules/") && /\.[cm]?[jt]sx?$/.test(cleanId);
      const withBoundaries = async (source: string): Promise<string | undefined> => {
        const kind = hasBoundaries() && isAppModule ? importerKind(cleanId) : undefined;
        // A *.client module in the server's graph is there only to be dropped or to fail.
        if (kind === undefined || (kind === "browser" && config.consumer === "server")) return undefined;
        const found = await rewriteClientImports(source, id, kind, async (specifier) => {
          // The import becomes a dynamic one, so resolve it as one. An alias
          // resolves again through this plugin, which refuses a static import.
          const target = await this.resolve(specifier, id, { skipSelf: true, kind: "dynamic-import" });
          if (target === null || target.external || !isClientComponent(target.id)) return false;
          // The server bundle drops the loader, so there is nothing to share.
          return config.consumer === "server" || clientComponentId(shortPath(target.id));
        });
        // Only the server bundle fails on these, and the browser's copy of the root layout has lost some.
        if (config.consumer === "server") unsupportedImports.set(cleanId, found.unsupported);
        return found.code;
      };
      if (config.consumer === "server") {
        if (!isAppModule) return undefined;
        const ssrGlobalsMode = options.ssrGlobals ?? "warn";
        if (ssrGlobalsMode !== "off" && moduleSide(cleanId) !== "client") {
          for (const finding of findSsrGlobalReads(code, shortPath(cleanId))) {
            if (ssrGlobalsMode === "error") this.error(finding.message);
            else this.warn(finding.message);
          }
        }
        const rewritten = await withBoundaries(code);
        const stripped = stripClientOnlyLoaders(rewritten ?? code, id) ?? rewritten;
        const marker = this.environment.mode === "build" && moduleSide(id) === "client" ? clientModuleMarker(shortPath(cleanId)) : "";
        const entryImports = ssrImports();
        const isCustomSsrEntry = entryImports.length > 0 && cleanId === normalizePath(resolve(root, build.ssrEntry));
        const prefix = isCustomSsrEntry ? entryImports.map((module) => `import ${JSON.stringify(module)};`).join("") : "";
        return stripped === undefined && marker === "" && prefix === "" ? undefined : { code: prefix + (stripped ?? code) + marker, map: null };
      }
      const stripped = cleanId === rootLayout() ? stripDocument(code, id, documentImports) : undefined;
      const browserCode = (await withBoundaries(stripped ?? code)) ?? stripped;
      const isClientEntry = config.consumer === "client" && !isInternal(config) && cleanId === modulePath(build.clientEntry);
      const prefix = isClientEntry ? devImports().map((module) => `import ${JSON.stringify(module)};`).join("") : "";
      return browserCode === undefined && prefix === "" ? undefined : { code: prefix + (browserCode ?? code), map: null };
    },
    // The dev server bundle links each stylesheet the browser will load,
    // found in its own module graph, so the first request, before any
    // browser asks Vite for the client entry, gets them too. A change to any
    // file makes a new bundle, so the list follows added and removed imports.
    renderChunk(code, chunk) {
      if (!dev || this.environment.config.consumer !== "server" || this.environment.mode !== "build" || chunk.facadeModuleId === null) return undefined;
      const inlined = new Set<string>();
      const dynamic = new Set<string>();
      for (const id of this.getModuleIds()) {
        for (const imported of this.getModuleInfo(id)?.dynamicallyImportedIds ?? []) dynamic.add(imported);
        const [file, query] = id.split("?");
        if (file !== undefined && query !== undefined && query !== "direct" && isStylesheet(file)) inlined.add(file);
      }
      const scope = devBundleRoutes(this.environment.config);
      const { base } = this.environment.config;
      const bundles = inlinedStyles.get(root) ?? new Map<string, Set<string>>();
      bundles.set(JSON.stringify(scope ?? null), inlined);
      inlinedStyles.set(root, bundles);
      const graph: DevStyleGraph = { imports: (id) => this.getModuleInfo(id)?.importedIds, serverOnly: isServerOnly, dynamic };
      const routes = (scanned ??= scan());
      const styles = devStyles(graph, chunk.facadeModuleId, routes && scopeRoutes(routes, scope), modulePath, root, base);
      const filled = fillDevAssets(code, devAssets(clientUrl(), styles, base));
      return filled === undefined ? undefined : { code: filled, map: null };
    },
    // A build calls this once per environment, and the plugin's own Vite
    // instances (the routes.json server, the dev ssr.js builder) call it
    // too. Only the app's own instance writes types, and only when the
    // routes differ from what it last wrote.
    async buildStart() {
      scanned = scan();
      const { config, mode } = this.environment;
      if (isInternal(config)) return;
      const layout = rootLayout();
      // Before any module loads, since a page may load the same CSS module first.
      if (mode === "build" && config.consumer === "client" && entries.ssr !== undefined && layout !== undefined && options.unsafeHydrateDocument !== true) {
        // For a plugin that can't resolve in the server build before that build starts.
        const resolveHere: Resolve = async (specifier, importer) => {
          searching = importer;
          try {
            return await this.resolve(specifier, importer, { skipSelf: true });
          } finally {
            searching = undefined;
          }
        };
        const found = await withServerResolve(this.environment, (resolveThere) =>
          documentFiles(readFileSync(layout, "utf8"), layout, {
            resolve: async (specifier, importer) => {
              // Whichever build really imports a module reports what is wrong with it.
              const target = (await resolveThere(specifier, importer).catch(() => null)) ?? (await resolveHere(specifier, importer).catch(() => null));
              return target === null || target.external !== false ? undefined : { id: target.id, sideEffects: target.moduleSideEffects !== false };
            },
            read: (file) => (existsSync(file) ? readFileSync(file, "utf8") : undefined),
            isAsset: config.assetsInclude,
          }),
        );
        documentImports = found.imports;
        documentIds.clear();
        for (const ids of found.imports.values()) for (const id of ids) documentIds.add(id);
        keptModules.clear();
        for (const id of found.unread) keptModules.add(id);
      }
      if (!typedClients && entries.ssr !== undefined) {
        writeBoundaryTypes();
        typedClients = true;
      }
      if (scanned === undefined) return;
      const key = JSON.stringify(scanned.routes);
      if (key === typedRoutes) return;
      writeRouteTypes(root, scanned, resolved);
      typedRoutes = key;
    },
    // A *.client module that a dynamic import brought into the server bundle
    // and that the bundler couldn't drop.
    generateBundle(_output, bundle) {
      if (this.environment.config.consumer !== "server") return;
      for (const chunk of Object.values(bundle)) {
        const [file] = chunk.type === "chunk" ? clientModulesIn(chunk.code) : [];
        if (file !== undefined) this.error(clientImportError(file, undefined));
      }
    },
    // The ssr build drops emitted assets, so routes.json is written here
    // rather than emitted.
    async writeBundle(output) {
      const config: ResolvedConfig = this.environment.config;
      if (entries.ssr === undefined || this.environment.name !== "ssr" || isInternal(config)) return;
      const manifest = await buildManifestFor(config, scanned);
      writeFileSync(resolve(output.dir ?? config.build.outDir, ROUTES_FILE), serializeRouteManifest(manifest));
    },
    configureServer(server) {
      if (isInternal(server.config)) return;
      const routesDir = resolve(root, resolved.routesDir);
      const appFiles = ["root", "app"].map((name) => resolve(root, dirname(resolved.routesDir), `${name}.tsx`));
      const logOptions = resolveLogOptions(options.log);
      // The generated modules read the routes folder, and fail while a 0.1
      // root.tsx or app.tsx exists. Once those change, browsers load them again.
      const regenerate = (): void => {
        for (const environment of Object.values(server.environments)) {
          for (const id of VIRTUAL_IDS) {
            const module = environment.moduleGraph.getModuleById(`\0${id}`);
            if (module !== undefined) environment.moduleGraph.invalidateModule(module);
          }
        }
        server.ws.send({ type: "full-reload" });
      };
      const update = (file: string): void => {
        if (appFiles.includes(file)) {
          regenerate();
          return;
        }
        const rel = relative(routesDir, file);
        if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return;
        try {
          const before = JSON.stringify(scanned?.routes);
          scanned = scanRoutes(resolved.routesDir, { root });
          writeRouteTypes(root, scanned, resolved);
          typedRoutes = JSON.stringify(scanned.routes);
          if (JSON.stringify(scanned.routes) !== before) regenerate();
        } catch (error) {
          server.config.logger.error(formatEvent("vite", "✗", error instanceof Error ? error.message : String(error), logOptions));
        }
      };
      const updateClientTypes = (file: string): void => {
        if (entries.ssr === undefined || !isClientComponent(file)) return;
        try {
          writeBoundaryTypes();
        } catch (error) {
          server.config.logger.error(formatEvent("vite", "✗", error instanceof Error ? error.message : String(error), logOptions));
        }
      };
      server.watcher.on("add", updateClientTypes).on("change", updateClientTypes).on("unlink", updateClientTypes);
      server.watcher.on("add", update).on("unlink", update).on("addDir", update).on("unlinkDir", update);
      // The page loads the client entry itself, so nothing imports it.
      // Nor may anything have imported an image yet that a server render shows.
      const loadedFiles = new Set([modulePath(build.clientEntry)]);
      serves = (req) => servesModule(server, req, loadedFiles);
      const bundler = createSsrBundler(server.config, (id) => loadDevAsset(server, id, (file) => loadedFiles.add(file)));
      const endpoints = installDevEndpoints(server, {
        ssrEntry: entries.ssr ?? build.ssrEntry,
        ignore: [resolved.generatedDir, build.outDir],
        // Read the folder again here so a request before buildStart still sees the routes.
        manifest: () => loadRouteManifest(server, (scanned ??= scan())),
        bundle: bundler.bundle,
        // Only a Go server asks for routes.json, so only then is building it early worth it.
        prebuild: goEnabled(),
        inlined: (file) => isInlined(root, normalizePath(file)),
        serves,
        symbolicate: bundler.symbolicate,
      });
      // Build routes.json while Go compiles, once Vite is listening and its
      // ssr environment can run modules. ssr.js waits for Go to say which
      // routes it needs. In middleware mode the first request builds both.
      if (goEnabled()) server.httpServer?.once("listening", endpoints.warm);
      if (logOptions.browser !== false) installBrowserLog(server, logOptions);
      if (goEnabled()) installGoDev(server, resolveGoOptions(root, options.go), undefined, logOptions, resolved.generatedDir);
    },
  };
}

export default gosolid;
