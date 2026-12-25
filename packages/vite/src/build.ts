import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import {
  createBuilder,
  createServer,
  isRunnableDevEnvironment,
  type EnvironmentOptions,
  type InlineConfig,
  type Plugin,
  type PluginOption,
  type ResolvedConfig,
  type UserConfig,
  type ViteBuilder,
  type ViteDevServer,
} from "vite";
import { clientStyles } from "./client-styles.js";
import { buildRouteManifest, type RouteManifest, type RouteModuleExports } from "./manifest.js";
import type { ScannedRoutes } from "./routes.js";
import { symbolicateStack, type RawSourceMap } from "./sourcemap.js";

/** Where the client and server builds read from and write to, relative to the Vite root. */
export interface BuildOptions {
  /** The build output folder. Defaults to `dist`. */
  readonly outDir?: string;
  /**
   * The server entry, bundled into `<outDir>/ssr.js`. Defaults to
   * `src/entry-server.tsx`. While that file doesn't exist and the routes
   * folder does, the plugin's `virtual:gosolid/entry-server.tsx` is used.
   */
  readonly ssrEntry?: string;
  /**
   * The browser entry, built into `<outDir>/client/`. Defaults to
   * `src/entry-client.tsx`. While that file doesn't exist and the routes
   * folder does, the plugin's `virtual:gosolid/entry-client.tsx` is used.
   */
  readonly clientEntry?: string;
}

/** The build options with every default filled in. */
export interface ResolvedBuildOptions {
  readonly outDir: string;
  readonly ssrEntry: string;
  readonly clientEntry: string;
}

/** The server bundle's file name inside `outDir`. */
export const SSR_FILE = "ssr.js";
/** The global the server bundle's exports, if it has any, are assigned to. */
export const SSR_GLOBAL = "__gosolid_ssr";
/** The route table's file name inside `outDir`. */
export const ROUTES_FILE = "routes.json";
/** The client build's folder inside `outDir`. */
export const CLIENT_DIR = "client";

/** The empty file that keeps a build folder in git, so a fresh clone satisfies Go's `//go:embed all:dist`. */
export const GITKEEP = ".gitkeep";

/**
 * A plugin that puts back each `.gitkeep` that was in `dirs` (relative to the
 * Vite root) or in the environment's outDir when the build started. Vite
 * deletes it when it empties outDir, which leaves `git status` dirty and a
 * fresh build of the Go app without the folder it embeds.
 */
export function keepGitkeep(dirs: readonly string[]): Plugin {
  let kept = new Map<string, Buffer>();
  return {
    name: "lunarhue:gosolid-gitkeep",
    buildStart() {
      const { root, build } = this.environment.config;
      kept = new Map();
      for (const dir of new Set([...dirs, build.outDir])) {
        const file = resolve(root, dir, GITKEEP);
        if (existsSync(file)) kept.set(file, readFileSync(file));
      }
    },
    writeBundle() {
      for (const [file, content] of kept) {
        if (existsSync(file)) continue;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, content);
      }
    },
  };
}

/** Fills in the defaults for any build option left out. */
export function resolveBuildOptions(options: BuildOptions = {}): ResolvedBuildOptions {
  return {
    outDir: options.outDir ?? "dist",
    ssrEntry: options.ssrEntry ?? "src/entry-server.tsx",
    clientEntry: options.clientEntry ?? "src/entry-client.tsx",
  };
}

/** The module each environment builds from: a file relative to the Vite root, a virtual id, or undefined for none. */
export interface AppEntries {
  readonly client?: string | undefined;
  readonly ssr?: string | undefined;
}

/** What the ssr build's `build.minify` can be set to. */
export type SsrMinify = NonNullable<EnvironmentOptions["build"]>["minify"];

/**
 * The `minify` the plugin gives the ssr build, or undefined to leave it to
 * the app and Vite. A production build minifies ssr.js, which Vite would
 * leave as is for a server environment, unless the app sets `build.minify`
 * or `environments.ssr.build.minify` itself. The dev server's ssr.js is never
 * minified, so it rebuilds faster and its stack traces stay readable.
 */
export function ssrMinify(config: UserConfig, command: "build" | "serve", devBundle: boolean): SsrMinify {
  if (devBundle) return false;
  if (command !== "build") return undefined;
  if (config.build?.minify !== undefined || config.environments?.ssr?.build?.minify !== undefined) return undefined;
  return "oxc";
}

/**
 * The `environments` config for a GoSolid app. The client build is ES modules
 * in `<outDir>/client/`, split per dynamic import, with a Vite manifest. The
 * `ssr` build is one IIFE at `<outDir>/ssr.js` for quickjs-ng: every
 * dependency is bundled, nothing resolves to a Node built-in, packages resolve
 * with the `worker` condition the way Solid's server build expects, and
 * `process.env.NODE_ENV` is replaced since QuickJS has no `process`. The
 * client build empties its folder but keeps any `.gitkeep` there or in
 * `<outDir>`. `minify`, when set, becomes the ssr build's. An entry
 * left undefined leaves its environment as Vite would have it, so apps
 * without one build as before. `keep` has the modules `clientStyles` keeps in
 * the client build.
 */
export function environmentsConfig(
  options: ResolvedBuildOptions,
  entries: AppEntries,
  minify?: SsrMinify,
  keep?: ReadonlySet<string>,
): Record<string, EnvironmentOptions> {
  const environments: Record<string, EnvironmentOptions> = {};
  if (entries.client !== undefined) {
    environments.client = {
      build: {
        outDir: posix.join(options.outDir, CLIENT_DIR),
        manifest: true,
        rolldownOptions: { input: entries.client, plugins: [keepGitkeep([options.outDir]), clientStyles(keep)] },
      },
    };
  }
  if (entries.ssr !== undefined) {
    environments.ssr = {
      consumer: "server",
      keepProcessEnv: false,
      resolve: {
        noExternal: true,
        external: [],
        builtins: [],
        conditions: ["worker", "module", "development|production"],
        externalConditions: [],
      },
      build: {
        ssr: true,
        outDir: options.outDir,
        // The client build shares outDir, so emptying it here would delete it.
        emptyOutDir: false,
        copyPublicDir: false,
        emitAssets: false,
        target: "es2023",
        ...(minify === undefined ? {} : { minify }),
        rolldownOptions: {
          input: entries.ssr,
          platform: "neutral",
          // The entry talks to QuickJS through globals. The name only keeps
          // Rolldown from warning when the entry also has exports.
          output: { format: "iife", name: SSR_GLOBAL, entryFileNames: SSR_FILE, codeSplitting: false },
        },
      },
    };
  }
  return environments;
}

// The plugin adds this marker to the Vite instances it starts for itself, so
// its own hooks know to skip dev endpoints and routes.json there.
const internalName = "lunarhue:gosolid-internal";
const internalMarker: Plugin = { name: internalName };

/** Whether `config` belongs to a Vite instance the plugin started for itself. */
export const isInternal = (config: ResolvedConfig): boolean => config.plugins.some((plugin) => plugin.name === internalName);

// The dev server's ssr.js builder carries this marker too, so the plugin
// knows that build is for dev: it keeps the dev server's base and points the page at
// Vite's modules instead of a client build. Its api names the routes the
// build in progress is for.
const devBundleName = "lunarhue:gosolid-dev-bundle";

/** What the dev ssr.js builder's marker plugin carries on `api`. */
interface DevBundleScope {
  /** The route ids the build in progress bundles, or undefined for every route. */
  routes: readonly string[] | undefined;
}

const isScope = (api: unknown): api is DevBundleScope =>
  typeof api === "object" && api !== null && "routes" in api && (api.routes === undefined || Array.isArray(api.routes));

/**
 * The route ids the dev ssr.js build `config` belongs to is for, or undefined
 * when it bundles every route or isn't a dev ssr.js build.
 */
export function devBundleRoutes(config: ResolvedConfig): readonly string[] | undefined {
  const api: unknown = config.plugins.find((plugin) => plugin.name === devBundleName)?.api;
  return isScope(api) ? api.routes : undefined;
}

/** Whether `plugins`, as a Vite config lists them, include the dev ssr.js builder's marker. */
export function isDevBundle(plugins: readonly PluginOption[] | undefined): boolean {
  const found = (option: PluginOption): boolean => {
    if (Array.isArray(option)) return option.some(found);
    return typeof option === "object" && option !== null && "name" in option && option.name === devBundleName;
  };
  return (plugins ?? []).some(found);
}

// The name @solidjs/vite-plugin gives the plugin that compiles JSX.
const solidPluginName = "solid";
const isSolidPlugin = (plugin: object): plugin is Plugin => "name" in plugin && plugin.name === solidPluginName;

/**
 * Makes Solid's plugin compile the dev ssr.js the way it compiles the dev
 * server's browser modules. It picks its dev mode from the Vite command,
 * and ssr.js is built with the "build" one, so it would inline `<Show>` in
 * ssr.js and keep the component in the browser. The hydration keys then
 * differ and what is inside never hydrates. This hands its `config` hook the
 * "serve" command for one call, so an explicit `solid({ dev })` still wins.
 */
async function solidInDevMode(plugins: readonly PluginOption[] | undefined): Promise<void> {
  for (const option of plugins ?? []) {
    const plugin = await option;
    if (Array.isArray(plugin)) {
      await solidInDevMode(plugin);
      continue;
    }
    if (!plugin || !isSolidPlugin(plugin) || plugin.config === undefined) continue;
    const hook = plugin.config;
    const handler = typeof hook === "function" ? hook : hook.handler;
    const once: typeof handler = function (config, env) {
      // An inline plugin belongs to the dev server too, so leave it as it was.
      plugin.config = hook;
      return handler.call(this, config, { ...env, command: "serve" });
    };
    plugin.config = typeof hook === "function" ? once : { ...hook, handler: once };
  }
}

/** The inline config the app was started with, marked internal, with `overrides` on top. */
function internalConfig(config: ResolvedConfig, overrides: InlineConfig): InlineConfig {
  const inline = config.inlineConfig;
  return {
    ...inline,
    ...overrides,
    root: config.root,
    mode: config.mode,
    logLevel: overrides.logLevel ?? "warn",
    plugins: [...(overrides.plugins ?? inline.plugins ?? []), internalMarker],
  };
}

/** Every page and layout module the scan refers to, each once, without page.client modules, which only run in the browser. */
const routeModules = (scanned: ScannedRoutes): string[] => [
  ...new Set(scanned.routes.flatMap((route) => [...route.layouts, ...(route.clientOnly === true ? [] : [route.module])])),
];

const exportsOf = (module: Record<string, unknown>): RouteModuleExports => ({ route: module.route, meta: module.meta, data: module.data });

/**
 * Builds routes.json, reading each route module's `route.meta` and `route.data` through
 * the server's `ssr` environment, so the modules go through the app's own
 * plugins.
 */
export async function loadRouteManifest(server: ViteDevServer, scanned: ScannedRoutes | undefined): Promise<RouteManifest> {
  if (scanned === undefined) return { version: 1, routes: [] };
  const environment = server.environments.ssr;
  if (environment === undefined || !isRunnableDevEnvironment(environment)) {
    throw new Error("gosolid[GS401]: the dev server's ssr environment can't run modules, so routes.json can't read meta and data.");
  }
  // Import them all at once: the runner transforms each module on demand,
  // and one at a time leaves it idle. The manifest takes routes in scan order.
  const modules = routeModules(scanned);
  const exports = await Promise.all(modules.map(async (module) => exportsOf(await environment.runner.import(resolve(server.config.root, module)))));
  const loaded = new Map(modules.map((module, i) => [module, exports[i]]));
  return buildRouteManifest(scanned, (module) => loaded.get(module));
}

/**
 * Builds routes.json for a production build. Route modules run in a
 * short-lived dev server started from the same config, since a build has no
 * way to run them.
 */
export async function buildManifestFor(config: ResolvedConfig, scanned: ScannedRoutes | undefined): Promise<RouteManifest> {
  if (scanned === undefined) return { version: 1, routes: [] };
  const server = await createServer(
    internalConfig(config, {
      appType: "custom",
      server: { ...config.inlineConfig.server, middlewareMode: true, ws: false, watch: null },
    }),
  );
  try {
    return await loadRouteManifest(server, scanned);
  } finally {
    await server.close();
  }
}

/** Builds the server bundle in memory, for the dev server to hand to Go. */
export interface SsrBundler {
  /**
   * Bundles the `ssr` environment again and returns ssr.js. With `routes`,
   * a list of route ids, the route table holds only those routes and the
   * not-found route, so the build reads only their modules.
   */
  readonly bundle: (routes?: readonly string[]) => Promise<string>;
  /** Rewrites `ssr.js:L:C` frames in `stack` using the latest in-memory dev source map, to paths from the app root unless `absolute`. */
  readonly symbolicate: (stack: string, routes?: readonly string[], absolute?: boolean) => string;
}

const scopeKey = (routes: readonly string[] | undefined): string => (routes === undefined ? "*" : JSON.stringify(routes));

/**
 * An `SsrBundler` for the app `config` belongs to. It sets up its Vite
 * builder once and reuses it. Builds run one at a time, since they share
 * the builder and the marker that says which routes the build is for.
 *
 * The builder would give an imported image the URL of a hashed file that
 * nothing writes in dev, so `loadAsset` gets each module id first and may
 * return the source of the module the browser loads for it.
 */
export function createSsrBundler(config: ResolvedConfig, loadAsset?: (id: string) => Promise<string | undefined>): SsrBundler {
  let builder: Promise<ViteBuilder> | undefined;
  const scope: DevBundleScope = { routes: undefined };
  const marker: Plugin<DevBundleScope> = {
    name: devBundleName,
    api: scope,
    enforce: "pre",
    // Before Solid's own config hook, wherever the app lists its plugin.
    config: { order: "pre", handler: (user) => solidInDevMode(user.plugins) },
    async load(id) {
      const code = await loadAsset?.(id);
      // Unused, the module goes, as Vite's own asset modules do.
      return code === undefined ? undefined : { code, map: { mappings: "" }, moduleSideEffects: false, moduleType: "js" };
    },
  };
  const maps = new Map<string, RawSourceMap>();
  let lastMap: RawSourceMap | undefined;
  // Nothing is written there, but the maps' sources are relative to it.
  let outDir = config.root;

  const build = async (routes: readonly string[] | undefined): Promise<string> => {
    const existingSsr = config.inlineConfig.environments?.ssr;
    builder ??= createBuilder(
      internalConfig(config, {
        // The dev server's, since the config file may set another for a build.
        base: config.base,
        build: { ...config.inlineConfig.build, write: false },
        environments: {
          ...config.inlineConfig.environments,
          ssr: {
            ...existingSsr,
            build: { ...existingSsr?.build, sourcemap: "hidden" },
          },
        },
        plugins: [...(config.inlineConfig.plugins ?? []), marker],
      }),
      null,
    );
    let ready: ViteBuilder;
    try {
      ready = await builder;
    } catch (error) {
      // A config error may be fixed by the next request, so try again then.
      builder = undefined;
      throw error;
    }
    const environment = ready.environments.ssr;
    if (environment === undefined) throw new Error("gosolid[GS402]: the app has no ssr environment to bundle.");
    scope.routes = routes;
    outDir = resolve(environment.config.root, environment.config.build.outDir);
    const result = await ready.build(environment);
    const outputs = Array.isArray(result) ? result : [result];
    for (const output of outputs) {
      if (!("output" in output)) continue;
      for (const file of output.output) {
        if (file.type === "chunk" && file.fileName === SSR_FILE) {
          if (file.map !== null && file.map !== undefined) {
            const rawMap: RawSourceMap = {
              sources: file.map.sources,
              mappings: file.map.mappings,
              ...(file.map.names === undefined ? {} : { names: file.map.names }),
            };
            maps.set(scopeKey(routes), rawMap);
            lastMap = rawMap;
          }
          return file.code;
        }
      }
    }
    throw new Error(`gosolid[GS403]: the ssr build produced no ${SSR_FILE}.`);
  };
  let queue: Promise<unknown> = Promise.resolve();
  return {
    bundle(routes) {
      // queue never rejects, so a failed build doesn't stop the next one.
      const next = queue.then(() => build(routes));
      queue = next.catch(() => undefined);
      return next;
    },
    symbolicate(stack, routes, absolute) {
      const map = (routes === undefined ? undefined : maps.get(scopeKey(routes))) ?? lastMap;
      return symbolicateStack(stack, map, config.root, outDir, absolute);
    },
  };
}
