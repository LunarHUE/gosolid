// Vite's record of which stylesheets each browser chunk needs, put right
// before Vite writes it to the manifest and to the browser's preload lists.
import { posix } from "node:path";
import type { Plugin, Rolldown } from "vite";

// What Vite names the one stylesheet of a build with `cssCodeSplit: false`.
const MERGED_STYLESHEET = "style.css";

interface RenderedChunk {
  /** The chunks it imports, in the order the browser runs them. */
  readonly imports: readonly string[];
  /** The stylesheet of the chunk's own modules. */
  readonly css: readonly string[];
}

/**
 * `chunk.imports` in the order `code` imports them. Vite 8.0 lists them in
 * another order, although the code it writes has the right one.
 */
function importsInOrder(context: Rolldown.PluginContext, code: string, chunk: Rolldown.RenderedChunk): readonly string[] {
  if (chunk.imports.length < 2) return chunk.imports;
  const known = new Set(chunk.imports);
  const ordered = new Set<string>();
  for (const node of context.parse(code).body) {
    if (!("source" in node) || node.source === null) continue;
    const name = posix.join(posix.dirname(chunk.fileName), node.source.value);
    if (known.has(name)) ordered.add(name);
  }
  // Whatever the code doesn't name goes last.
  return [...new Set([...ordered, ...known])];
}

/**
 * A plugin for the browser build that lists stylesheets in the order their
 * imports run in the emitted JavaScript. Vite folds a shared chunk with nothing but
 * CSS into the chunks that import it, after their own CSS, so a page's
 * overrides would lose. Here every chunk that is loaded by itself lists all
 * the CSS it needs, imports first, and a chunk only other chunks import lists
 * none.
 *
 * With `build.cssCodeSplit: false` no chunk lists the one stylesheet Vite
 * writes, so the entry does.
 *
 * `keep` has the ids of modules to keep although no browser code reads them:
 * the CSS modules and stylesheet URLs the root layout's `Document` renders.
 */
export function clientStyles(keep: ReadonlySet<string> = new Set()): Plugin {
  // By the chunk's name before hashing, which its importers call it by.
  const rendered = new Map<string, RenderedChunk>();
  return {
    name: "lunarhue:gosolid-client-styles",
    transform(_code, id) {
      return keep.has(id) ? { moduleSideEffects: "no-treeshake" } : undefined;
    },
    renderStart() {
      rendered.clear();
    },
    // Vite has emitted the chunk's own CSS by now, and only that.
    renderChunk(code, chunk) {
      rendered.set(chunk.fileName, { imports: importsInOrder(this, code, chunk), css: [...(chunk.viteMetadata?.importedCss ?? [])] });
      return null;
    },
    generateBundle(_options, bundle) {
      const outputs = Object.values(bundle);
      const chunks = outputs.filter((output): output is Rolldown.OutputChunk => output.type === "chunk");
      if (!this.environment.config.build.cssCodeSplit) {
        const merged = outputs.find((output) => output.type === "asset" && output.originalFileNames.includes(MERGED_STYLESHEET));
        if (merged === undefined) return;
        for (const chunk of chunks) if (chunk.isEntry) chunk.viteMetadata?.importedCss.add(merged.fileName);
        return;
      }
      const collect = (name: string, seen: Set<string>, css: Set<string>): void => {
        const chunk = rendered.get(name);
        if (chunk === undefined || seen.has(name)) return;
        seen.add(name);
        for (const imported of chunk.imports) collect(imported, seen, css);
        for (const file of chunk.css) css.add(file);
      };
      const dynamic = new Set(chunks.flatMap((chunk) => chunk.dynamicImports));
      for (const chunk of chunks) {
        const listed = chunk.viteMetadata?.importedCss;
        if (listed === undefined || !rendered.has(chunk.preliminaryFileName)) continue;
        const loaded = chunk.isEntry || chunk.isDynamicEntry || chunk.facadeModuleId !== null || dynamic.has(chunk.fileName);
        const css = new Set<string>();
        if (loaded) {
          collect(chunk.preliminaryFileName, new Set(), css);
          // Whatever another plugin added goes last.
          for (const file of listed) css.add(file);
        }
        listed.clear();
        for (const file of css) listed.add(file);
      }
    },
  };
}
