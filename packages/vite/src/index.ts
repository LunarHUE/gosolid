import { existsSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { Plugin } from "vite";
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
export { generateRouteTypes, writeRouteTypes, type GeneratedFile, type TypegenOptions, type WriteRouteTypesResult } from "./typegen.js";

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
 * there is one, fails the build on a route conflict, and writes route types
 * to `generatedDir`. The dev server writes them again when a file or folder
 * under the routes folder is added or removed. Other plugins read the scan
 * through `api.routes()`. Writing routes.json comes next.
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
      if (scanned !== undefined) writeRouteTypes(root, scanned, resolved);
    },
    configureServer(server) {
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
    },
  };
}

export default solidgo;
