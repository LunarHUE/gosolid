import type { Plugin } from "vite";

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

/** Fills in the defaults for any option left out. */
export function resolveOptions(options: SolidGoPluginOptions = {}): ResolvedSolidGoOptions {
  return {
    routesDir: options.routesDir ?? "src/routes",
    generatedDir: options.generatedDir ?? ".solidgo",
  };
}

/**
 * The SolidGo Vite plugin. It will scan the routes folder, write routes.json
 * for the Go server and generate route types. For now it only resolves its
 * options and exposes them on `api`.
 */
export function solidgo(options: SolidGoPluginOptions = {}): Plugin<ResolvedSolidGoOptions> {
  return {
    name: "lunarhue:solidgo",
    enforce: "pre",
    api: resolveOptions(options),
  };
}

export default solidgo;
