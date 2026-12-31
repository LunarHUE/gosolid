// Resolves the imports Document reaches exactly as the server bundle will,
// while the browser build, which comes first, is starting.
import { build, BuildEnvironment, createBuilder, createLogger, type Plugin, type ResolvedConfig, type Rolldown, type ViteBuilder } from "vite";

/** Resolves an import with every plugin of a build. */
export type Resolve = (specifier: string, importer: string) => Promise<Rolldown.ResolvedId | null>;

// Named by itself, since the plugin that calls this is one of the server's too.
const SELF = "lunarhue:gosolid";
const ENTRY = "\0gosolid:document-resolver";

/** What the function `withServerResolve` gives resolves to the app's root, which root-relative globs start from. */
export const ROOT = "\0gosolid:root";

// The builder of each browser environment. Module state, since Vite gives
// every environment its own copy of the plugins.
const builders = new WeakMap<object, ViteBuilder>();

/** Notes the builder, so `withServerResolve` finds the server environment beside the browser's. */
export function rememberBuilder(builder: ViteBuilder): void {
  const { client } = builder.environments;
  if (client !== undefined) builders.set(client, builder);
}

// What resolves imports in a plugin, and nothing that loads, writes or logs.
// Vite's own resolver and aliases are native plugins without hooks to pick.
function resolverOf(plugin: Plugin): Plugin | undefined {
  if (plugin.name === SELF) return undefined;
  if (plugin.name.startsWith("builtin:")) return plugin.name === "builtin:vite-resolve" || plugin.name === "builtin:vite-alias" ? plugin : undefined;
  return plugin.resolveId === undefined ? undefined : { name: plugin.name, resolveId: plugin.resolveId };
}

/**
 * Calls `use` with a function that resolves imports in the server
 * environment: its plugins, which see `this.environment` as the server's, its
 * conditions and its aliases.
 *
 * Only a bundler can run those plugins, since some are native. So this
 * bundles one empty module with their `resolveId` hooks alone. It loads no app
 * file and writes nothing. The plugins' other hooks, `buildStart` among them,
 * wait for the real server build.
 */
export async function withServerResolve<T>(client: { readonly getTopLevelConfig: () => ResolvedConfig }, use: (resolve: Resolve) => Promise<T>): Promise<T> {
  const builder = builders.get(client);
  // A script may build the browser environment without building the app.
  const config = (builder?.environments["ssr"] ?? client).getTopLevelConfig();
  const server = config.environments["ssr"];
  if (server === undefined) throw new Error("gosolid: the build has no ssr environment.");
  let done: { readonly value: T } | undefined;
  const search: Plugin = {
    name: "lunarhue:gosolid-document-resolver",
    resolveId: { order: "pre", handler: (id) => (id === ENTRY ? id : undefined) },
    load: { order: "pre", handler: () => ({ code: "", moduleType: "js" }) },
    async buildStart() {
      const root: Rolldown.ResolvedId = { id: config.root, external: false, moduleSideEffects: false, meta: {} };
      done = { value: await use(async (specifier, importer) => (specifier === ROOT ? root : this.resolve(specifier, importer, { skipSelf: true }))) };
    },
  };
  // Vite 8.0 reads rollupOptions. Both names must point at the empty entry.
  const options = { ...server.build.rolldownOptions, input: ENTRY, output: {}, plugins: [] };
  const environment = new BuildEnvironment("ssr", {
    ...config,
    // The real build reports whatever is worth reporting.
    logger: createLogger("silent"),
    environments: {
      ...config.environments,
      ssr: {
        ...server,
        plugins: [search, ...server.plugins.flatMap((plugin) => resolverOf(plugin) ?? [])],
        build: { ...server.build, write: false, watch: null, lib: false, rolldownOptions: options, rollupOptions: options },
      },
    },
  });
  await environment.init();
  await (builder ?? (await createBuilder({ configFile: false, logLevel: "silent" }))).build(environment);
  if (done === undefined) throw new Error("gosolid: the search for Document's files didn't run.");
  return done.value;
}

/**
 * What the `import.meta.glob` call written as `call` in the module `importer`
 * imports eagerly, in order. Vite expands it, in a build of the call alone
 * that loads no app file and writes nothing. `resolve` resolves a pattern
 * that starts with an alias.
 */
export async function globImports(call: string, importer: string, root: string, resolve: (pattern: string) => Promise<string | undefined>): Promise<readonly string[]> {
  let found: readonly string[] = [];
  const expand: Plugin = {
    name: "lunarhue:gosolid-document-globs",
    enforce: "pre",
    resolveId: {
      order: "pre",
      async handler(id, from) {
        if (from === undefined) return id;
        // What a glob matches is always relative. Anything else is a pattern Vite asks for first.
        return id.startsWith(".") ? { id, external: true } : resolve(id);
      },
    },
    load: { order: "pre", handler: (id) => (id === importer ? `export default ${call};` : undefined) },
    // Not collected in resolveId, which runs for every import at once and so in any order.
    moduleParsed({ id, importedIds }) {
      if (id === importer) found = importedIds;
    },
  };
  try {
    await build({
      root,
      configFile: false,
      envDir: false,
      publicDir: false,
      logLevel: "silent",
      css: { postcss: {} },
      plugins: [expand],
      build: { write: false, rolldownOptions: { input: importer } },
    });
  } catch {
    // The real build reports a call Vite can't read.
    return [];
  }
  return found;
}
