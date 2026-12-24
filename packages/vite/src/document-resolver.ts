// Resolves the imports Document reaches the way the server bundle does, from
// inside the browser build, where plugins run for the browser.
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { BuildEnvironment, createFilter, createIdResolver, type Rolldown } from "vite";
import type { DocumentGraph } from "./document-files.js";

/** Resolves an import with the browser build's plugins. */
type PluginResolve = (specifier: string, importer: string) => Promise<Pick<Rolldown.ResolvedId, "id" | "external" | "moduleSideEffects"> | null>;

/** Whether the package `file` is in says its modules have side effects, read as Vite reads it. */
export function hasSideEffects(file: string): boolean {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const data: unknown = JSON.parse(readFileSync(manifest, "utf8").replace(/^\uFEFF/, ""));
      const listed = typeof data === "object" && data !== null && "sideEffects" in data ? data.sideEffects : undefined;
      if (!Array.isArray(listed)) return listed !== false;
      const patterns = listed.filter((entry) => typeof entry === "string").map((entry) => (entry.includes("/") ? entry : `**/${entry}`));
      // A filter without patterns matches everything.
      return patterns.length > 0 && createFilter(patterns, null, { resolve: dir })(file);
    }
    if (dirname(dir) === dir) return true;
  }
}

/**
 * A resolver for `documentFiles`. Vite's own resolver answers with the server
 * bundle's conditions, but it knows none of the app's plugins. So where
 * `resolve`, which does, finds something other than Vite alone finds for the
 * browser, a plugin chose that file and it counts for the server too.
 *
 * The server's file is never resolved for the browser again: the `browser` map
 * of its package would replace it.
 */
export function documentResolver(browser: Rolldown.PluginContext["environment"], resolve: PluginResolve): DocumentGraph["resolve"] {
  const config = browser.getTopLevelConfig();
  const server = new BuildEnvironment("ssr", config);
  const viteResolve = createIdResolver(config);
  // Whichever build really imports a module reports what is wrong with it.
  const resolveFor = (environment: typeof browser, specifier: string, importer: string): Promise<string | undefined> =>
    viteResolve(environment, specifier, importer).catch(() => undefined);
  return async (specifier, importer) => {
    const id = await resolveFor(server, specifier, importer);
    const found = await resolve(specifier, importer).catch(() => null);
    if (found !== null && (id === undefined || found.id === id || found.id !== (await resolveFor(browser, specifier, importer)))) {
      return found.external === false ? { id: found.id, sideEffects: found.moduleSideEffects !== false } : undefined;
    }
    return id !== undefined && isAbsolute(id) ? { id, sideEffects: hasSideEffects(id.split("?")[0] ?? id) } : undefined;
  };
}
