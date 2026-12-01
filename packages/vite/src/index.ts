import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { scanRoutes, type ScannedRoutes } from "./routes.js";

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

/** Settings for the SolidGo Vite plugin. */
export interface SolidGoPluginOptions {
  /** The folder of file routes, relative to the Vite root. Defaults to `src/routes`. */
  readonly routesDir?: string;
  /** Where generated route types go, relative to the Vite root. Defaults to `.solidgo`. */
  readonly generatedDir?: string;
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
 * there is one, and fails the build on a route conflict. Other plugins read
 * the result through `api.routes()`. Writing routes.json and route types
 * comes next.
 */
export function solidgo(options: SolidGoPluginOptions = {}): Plugin<SolidGoPluginApi> {
  const resolved = resolveOptions(options);
  let root = ".";
  let scanned: ScannedRoutes | undefined;
  return {
    name: "lunarhue:solidgo",
    enforce: "pre",
    api: { ...resolved, routes: () => scanned },
    configResolved(config) {
      root = config.root;
    },
    buildStart() {
      scanned = existsSync(resolve(root, resolved.routesDir)) ? scanRoutes(resolved.routesDir, { root }) : undefined;
    },
  };
}

export default solidgo;
