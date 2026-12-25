// The virtual modules the plugin generates, so an app needs no entry files,
// no route table and no asset wiring of its own:
//
// - `virtual:gosolid/routes`: the route table from the routes folder. The
//   client imports each route lazily, one chunk per module; the server
//   bundle imports them statically, since QuickJS runs one IIFE.
// - `virtual:gosolid/assets`: the URLs the page links, read from the client
//   build's Vite manifest, or Vite's own modules in dev.
// - `virtual:gosolid/entry-client.tsx` and `virtual:gosolid/entry-server.tsx`:
//   the entries used when `src/entry-client.tsx` or `src/entry-server.tsx`
//   doesn't exist.
// - `virtual:gosolid/client-component?file=…`: the `clientOnly()` component of
//   one `*.client.tsx` file, for every module of the browser build that imports it.
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import type { ScannedRoutes } from "./routes.js";

/** The route table, generated from the routes folder. */
export const ROUTES_ID = "virtual:gosolid/routes";
/** The browser build's URLs, for the server entry. */
export const ASSETS_ID = "virtual:gosolid/assets";
/** The browser entry used when the app has none. */
export const ENTRY_CLIENT_ID = "virtual:gosolid/entry-client.tsx";
/** The server entry used when the app has none. */
export const ENTRY_SERVER_ID = "virtual:gosolid/entry-server.tsx";
/** Opt-in FormatJS Intl polyfill and per-locale CLDR/timezone installer for QuickJS SSR. */
export const INTL_ID = "virtual:gosolid/intl";

/** The browser's `clientOnly()` component for one `*.client.tsx` file. The id has the file in its query, see `clientComponentId()`. */
const CLIENT_COMPONENT_ID = "virtual:gosolid/client-component?file=";

/** Every virtual module the plugin serves, besides those of client components. */
export const VIRTUAL_IDS: readonly string[] = [ROUTES_ID, ASSETS_ID, ENTRY_CLIENT_ID, ENTRY_SERVER_ID, INTL_ID];

/**
 * The id of the module that wraps `module`, a path relative to the app root.
 * The path is encoded, since a browser would resolve its `..` and Vite decode
 * its escapes, and each spelling would be another module.
 */
export const clientComponentId = (module: string): string => `${CLIENT_COMPONENT_ID}${Buffer.from(module).toString("base64url")}`;

/** The path `clientComponentId()` made `id` from, or undefined for any other id. */
export const clientComponentFile = (id: string): string | undefined =>
  id.startsWith(CLIENT_COMPONENT_ID) ? Buffer.from(id.slice(CLIENT_COMPONENT_ID.length), "base64url").toString() : undefined;

/** The source of the module that wraps the `*.client.tsx` file imported by `specifier`. Its importers share what one of them loaded. */
export const clientComponentModule = (specifier: string): string =>
  `import { clientOnly } from "@lunarhue/gosolid";\nexport default /*#__PURE__*/ clientOnly(() => import(${JSON.stringify(specifier)}));\n`;

/** `path`, which starts with a slash, under the dev server's `base`, which ends with one. */
export const withBase = (base: string, path: string): string => `${base.replace(/\/$/, "")}${path}`;

/** The URL a browser loads a virtual module from in dev, before the dev server's base. */
export const devUrl = (id: string): string => `/@id/__x00__${id}`;

/** One route's chunks and stylesheets. Mirrors `RouteAssets` in `@lunarhue/gosolid/server`. */
export interface RouteAssets {
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
}

/** What `virtual:gosolid/assets` exports. Mirrors `ClientAssets` in `@lunarhue/gosolid/server`. */
export interface ClientAssets {
  readonly entry: string;
  readonly scripts: readonly string[];
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
  readonly routes: { readonly [id: string]: RouteAssets };
  readonly modules?: { readonly [path: string]: RouteAssets } | undefined;
}

/** One chunk of a Vite manifest, as far as the plugin reads it. */
export interface ManifestChunk {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly imports?: readonly string[];
  readonly dynamicImports?: readonly string[];
  readonly css?: readonly string[];
}

/** A client build's `.vite/manifest.json`. */
export type ViteManifest = { readonly [key: string]: ManifestChunk };

/**
 * The source of `virtual:gosolid/routes`: `export const routes`, one entry
 * per scanned route with its id, Go pattern, layouts, the layouts' files as
 * routes.json lists them, whether the first layout is the root layout,
 * error modules, the level each error module wraps, and page.
 * `paths` turns a module path relative to the app root into the specifier to
 * import it by. With `lazy`, every module is a `() => import()`.
 *
 * A `page.client.tsx` page is wrapped in `clientOnly()`, without its `data`
 * or `route.meta`, which Go never reads. The server bundle
 * never imports it and renders an empty page inside its layouts; the browser
 * hydrates that, then mounts the page. Its layouts read the same meta on both
 * sides.
 *
 * When `scanned` is only a part of `all`, the table also keeps the id and path
 * of every route, without its modules, under the symbol the router's
 * `ROUTE_PATHS` names. The trailing-slash policy then holds for links to the
 * routes left out.
 */
export function routesModule(scanned: ScannedRoutes, paths: (module: string) => string, lazy: boolean, all: ScannedRoutes = scanned): string {
  const names = new Map<string, string>();
  const lines: string[] = [];
  const clientPages = new Set(scanned.routes.filter((route) => route.clientOnly === true).map((route) => route.module));
  if (clientPages.size > 0) lines.push(`import { clientOnly as __clientOnly } from "@lunarhue/gosolid";`);
  const ref = (module: string): string => {
    let name = names.get(module);
    if (name === undefined) {
      name = `m${names.size}`;
      names.set(module, name);
      const spec = JSON.stringify(paths(module));
      if (clientPages.has(module)) {
        lines.push(
          lazy
            ? `const ${name} = () => import(${spec}).then(async (m) => { const page = __clientOnly(() => Promise.resolve(m)); await page.preload(); return { ...m, default: page, data: undefined, route: m.route && { ...m.route, meta: undefined } }; });`
            : `const ${name} = { default: __clientOnly() };`,
        );
      } else {
        lines.push(lazy ? `const ${name} = () => import(${spec});` : `import * as ${name} from ${spec};`);
      }
    }
    return name;
  };
  const entries = scanned.routes.map((route) => {
    const layouts = route.layouts.map(ref).join(", ");
    const layoutIds = route.layouts.map((layout) => JSON.stringify(layout)).join(", ");
    const errors = route.errors.map(ref).join(", ");
    const page = ref(route.module);
    const levels = route.errorLevels.join(", ");
    const optional = route.optionalSplat === true ? " optionalSplat: true," : "";
    const root = scanned.layout !== undefined && route.layouts[0] === scanned.layout ? " rootLayout: true," : "";
    return `  { id: ${JSON.stringify(route.id)}, path: ${JSON.stringify(route.path)},${optional} layouts: [${layouts}], layoutIds: [${layoutIds}],${root} errors: [${errors}], errorLevels: [${levels}], page: ${page} },`;
  });
  if (all.routes.length === scanned.routes.length) return [...lines, "export const routes = [", ...entries, "];", ""].join("\n");
  const known = all.routes.map(({ id, path, optionalSplat }) => ({ id, path, optionalSplat }));
  return [...lines, "export const routes = Object.defineProperty([", ...entries, `], Symbol.for("gosolid.routePaths"), { value: ${JSON.stringify(known)} });`, ""].join("\n");
}

/** What the generated entries render. */
export interface AppModules {
  /** The root layout, `src/routes/layout.tsx`, as an import specifier, if it exists. */
  readonly layout?: string | undefined;
  /** Hydrate the whole document instead of `#app`. */
  readonly unsafeHydrateDocument?: boolean | undefined;
}

/** The source of `virtual:gosolid/entry-client.tsx`. `devImports` are the dev-only modules it imports first. */
export function entryClientModule(modules: AppModules, devImports: readonly string[] = []): string {
  const unsafe = modules.unsafeHydrateDocument === true ? ", unsafeHydrateDocument: true" : "";
  return [
    ...devImports.map((module) => `import ${JSON.stringify(module)};`),
    `import { hydrateApp } from "@lunarhue/gosolid/client";`,
    `import { routes } from ${JSON.stringify(ROUTES_ID)};`,
    `hydrateApp({ routes, hot: import.meta.hot${unsafe} });`,
    "",
  ].join("\n");
}

/**
 * The source of `virtual:gosolid/entry-server.tsx`. It hands the server
 * entry the root layout's exports, for its `Document`. `ssrImports` are
 * server-only setup modules imported first.
 */
export function entryServerModule(modules: AppModules, ssrImports: readonly string[] = []): string {
  const options = [
    "routes",
    "assets",
    ...(modules.layout === undefined ? [] : ["layout"]),
    ...(modules.unsafeHydrateDocument === true ? ["unsafeHydrateDocument: true"] : []),
  ];
  return [
    ...ssrImports.map((module) => `import ${JSON.stringify(module)};`),
    `import { createServerEntry } from "@lunarhue/gosolid/server";`,
    `import { routes } from ${JSON.stringify(ROUTES_ID)};`,
    `import assets from ${JSON.stringify(ASSETS_ID)};`,
    ...(modules.layout === undefined ? [] : [`import * as layout from ${JSON.stringify(modules.layout)};`]),
    `createServerEntry({ ${options.join(", ")} });`,
    "",
  ].join("\n");
}

/** Resolved Intl data files used to generate `virtual:gosolid/intl`. */
export interface IntlVirtualInput {
  readonly dataModules: readonly string[];
  readonly defaultLocale: string;
  readonly defaultTimeZone: string;
  readonly extras: readonly ("ListFormat" | "RelativeTimeFormat" | "DisplayNames")[];
  readonly coreSpecifier?: string;
  readonly extraSpecifiers?: Readonly<Partial<Record<"ListFormat" | "RelativeTimeFormat" | "DisplayNames", string>>>;
}

const defaultExtraSpecifiers: Readonly<Record<"ListFormat" | "RelativeTimeFormat" | "DisplayNames", string>> = {
  ListFormat: "@lunarhue/gosolid-intl/list-format",
  RelativeTimeFormat: "@lunarhue/gosolid-intl/relative-time-format",
  DisplayNames: "@lunarhue/gosolid-intl/display-names",
};

/** The source of `virtual:gosolid/intl`, loaded before app modules in `ssr.js`. */
export function intlModule(input: IntlVirtualInput): string {
  const core = input.coreSpecifier ?? "@lunarhue/gosolid-intl/core";
  return [
    `import { setDefaultLocale, setDefaultTimeZone } from ${JSON.stringify(core)};`,
    ...input.extras.map((extra) => `import ${JSON.stringify(input.extraSpecifiers?.[extra] ?? defaultExtraSpecifiers[extra])};`),
    ...input.dataModules.map((file) => `import ${JSON.stringify(file)};`),
    `setDefaultLocale(${JSON.stringify(input.defaultLocale)});`,
    `setDefaultTimeZone(${JSON.stringify(input.defaultTimeZone)});`,
    "",
  ].join("\n");
}

/** The stylesheets a dev page links: the entry's, and each route's beyond them. `modules` has the files of each `lazy()` module. */
export interface DevStyles {
  readonly css: readonly string[];
  readonly routes: { readonly [id: string]: RouteAssets };
  readonly modules?: { readonly [path: string]: RouteAssets };
}

/**
 * The assets in dev: Vite's client, then the entry, both served by Vite, and
 * the stylesheets and `lazy()` modules `devStyles` found, so the first paint
 * is styled and the browser can import those modules before it hydrates.
 * `base` is the dev server's, which `entry` leaves out and `styles` has.
 */
export function devAssets(entry: string, styles: DevStyles = { css: [], routes: {} }, base = "/"): ClientAssets {
  return { entry: withBase(base, entry), scripts: [withBase(base, "/@vite/client")], css: styles.css, modulepreload: [], routes: styles.routes, modules: styles.modules };
}

const styleFile = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;
// `file`'s path from `root`, and the path Vite's dev server serves it at under `base`.
function devPath(file: string, root: string, base: string): { readonly rel: string; readonly url: string } {
  const rel = posix.relative(root, file);
  const outside = rel.startsWith("../") || rel === ".." || posix.isAbsolute(rel);
  return { rel, url: withBase(base, outside ? `/@fs${file.startsWith("/") ? "" : "/"}${file}` : `/${rel}`) };
}
// Imports of a stylesheet that don't apply it to the page.
const unlinked = new Set(["inline", "raw", "url", "worker", "sharedworker"]);

/**
 * The URL Vite's dev server answers with `id`'s compiled CSS: the path from
 * `root`, or `/@fs/` and the absolute path outside it, under the dev server's
 * `base`, plus `?direct`.
 * Undefined unless `id` is a stylesheet whose import applies it to the page,
 * so `?inline`, `?raw` and `?url` imports have none.
 */
export function devStyleUrl(id: string, root: string, base = "/"): string | undefined {
  if (id.startsWith("\0")) return undefined;
  const query = id.indexOf("?");
  const file = (query === -1 ? id : id.slice(0, query)).replaceAll("\\", "/");
  if (!styleFile.test(file)) return undefined;
  if (query !== -1 && [...new URLSearchParams(id.slice(query + 1)).keys()].some((key) => unlinked.has(key))) return undefined;
  return `${devPath(file, root, base).url}?direct`;
}

/** What `devStyles` reads from the server bundle's module graph. */
export interface DevStyleGraph {
  /** The modules `id` imports statically, in source order, or undefined when the bundle doesn't have it. */
  readonly imports: (id: string) => readonly string[] | undefined;
  /** Whether `id` only runs on the server: the browser never loads what it imports. */
  readonly serverOnly: (id: string) => boolean;
  /** The modules the bundle imports with `import()`. */
  readonly dynamic?: Iterable<string>;
}

/**
 * The stylesheets the browser applies in dev, found in the dev server
 * bundle's module graph and in the order the browser runs them: those the
 * entry reaches without going through `virtual:gosolid/routes`, then for
 * each route those its layouts, error modules and page reach beyond the
 * entry's. Like a production build, it skips what server-only modules import
 * themselves, the server entry's own stylesheets included, and follows
 * static imports only. A `page.client.tsx` isn't in the server bundle, so
 * its stylesheets aren't either.
 *
 * `modules` lists what the bundle imports with `import()`, by the path from
 * the root that Solid's compiler gives `lazy()`: the URL the browser imports
 * the module from, and the stylesheets it reaches beyond the entry's. Solid
 * takes any URL that doesn't end in .css for a script, so a .scss or .less
 * file is left for Vite to inject. Every URL starts with `base`, the dev server's.
 */
export function devStyles(
  graph: DevStyleGraph,
  entry: string,
  scanned: ScannedRoutes | undefined,
  paths: (module: string) => string,
  root: string,
  base = "/",
): DevStyles {
  const routesId = `\0${ROUTES_ID}`;
  const walk = (id: string, seen: Set<string>, css: string[], start = false): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const url = devStyleUrl(id, root, base);
    if (url !== undefined) {
      css.push(url);
      return;
    }
    if (id === routesId || (!start && graph.serverOnly(id))) return;
    for (const imported of graph.imports(id) ?? []) {
      if (!start || devStyleUrl(imported, root) === undefined) walk(imported, seen, css);
    }
  };
  const shared = new Set<string>();
  const css: string[] = [];
  walk(entry, shared, css, true);
  const routes: Record<string, RouteAssets> = {};
  for (const route of scanned?.routes ?? []) {
    const seen = new Set(shared);
    const routeCss: string[] = [];
    for (const module of [...route.layouts, ...route.errors, route.module]) walk(paths(module), seen, routeCss);
    if (routeCss.length > 0) routes[route.id] = { css: routeCss, modulepreload: [] };
  }
  const modules: Record<string, RouteAssets> = {};
  for (const id of graph.dynamic ?? []) {
    if (id.startsWith("\0")) continue;
    const at = id.indexOf("?");
    const query = at === -1 ? "" : id.slice(at);
    const { rel, url } = devPath(at === -1 ? id : id.slice(0, at), root, base);
    const moduleCss: string[] = [];
    walk(id, new Set(shared), moduleCss);
    modules[rel + query] = { css: moduleCss.filter((href) => href.endsWith(".css?direct")), modulepreload: [url + query] };
  }
  return { css, routes, modules };
}

// The dev server bundle's `virtual:gosolid/assets` exports this string until
// its chunk is rendered and the module graph, with every stylesheet, is known.
const devAssetsMark = "__gosolid_dev_assets__";
const devAssetsMarks = new RegExp(`(["'\`])${devAssetsMark}\\1`, "g");

/** The source of `virtual:gosolid/assets` in the dev server bundle, for `fillDevAssets` to complete. */
export const devAssetsModule = (): string => `export default ${JSON.stringify(devAssetsMark)};\n`;

/** `code` with `assets` in place of what `devAssetsModule` exported, or undefined when `code` doesn't have it. */
export function fillDevAssets(code: string, assets: ClientAssets): string | undefined {
  if (!code.includes(devAssetsMark)) return undefined;
  return code.replace(devAssetsMarks, () => JSON.stringify(assets));
}

// The files a chunk and everything it imports statically need, each once. A
// chunk's own CSS comes after its imports', so it can override theirs.
function collect(manifest: ViteManifest, key: string, seen: Set<string>, js: string[], css: string[]): void {
  if (seen.has(key)) return;
  seen.add(key);
  const chunk = manifest[key];
  if (chunk === undefined) return;
  js.push(chunk.file);
  for (const imported of chunk.imports ?? []) collect(manifest, imported, seen, js, css);
  css.push(...(chunk.css ?? []).filter((file) => !css.includes(file)));
}

/**
 * The assets of a production build, from its Vite manifest: the entry, its
 * stylesheets and the chunks it imports, and for each route the chunks and
 * stylesheets of its layouts, error modules and page that the entry doesn't
 * already load. `modules` has the same for each dynamically imported module,
 * by the manifest key Solid's compiler gives `lazy()`, always with the
 * module's own chunk first. Every URL starts with `base`.
 */
export function buildAssets(manifest: ViteManifest, base: string, scanned: ScannedRoutes | undefined): ClientAssets {
  const entryKey = Object.keys(manifest).find((key) => manifest[key]?.isEntry === true);
  const entry = entryKey === undefined ? undefined : manifest[entryKey];
  if (entryKey === undefined || entry === undefined) throw new Error("gosolid[GS404]: the client build's manifest has no entry chunk.");
  const url = (file: string): string => `${base}${file}`;
  const shared = new Set<string>();
  const js: string[] = [];
  const css: string[] = [];
  collect(manifest, entryKey, shared, js, css);
  const routes: Record<string, RouteAssets> = {};
  for (const route of scanned?.routes ?? []) {
    const seen = new Set(shared);
    const routeJs: string[] = [];
    const routeCss: string[] = [];
    for (const module of [...route.layouts, ...route.errors, route.module]) collect(manifest, module, seen, routeJs, routeCss);
    routes[route.id] = { css: routeCss.filter((file) => !css.includes(file)).map(url), modulepreload: routeJs.map(url) };
  }
  const modules: Record<string, RouteAssets> = {};
  // Not by isDynamicEntry: the Solid plugin emits each dynamic import as a
  // chunk, and Rolldown then writes a manifest without that flag.
  for (const key of new Set(Object.values(manifest).flatMap((chunk) => chunk.dynamicImports ?? []))) {
    const seen = new Set(shared);
    // The entry may import the module too. Its chunk is still what `lazy()` loads.
    seen.delete(key);
    const moduleJs: string[] = [];
    const moduleCss: string[] = [];
    collect(manifest, key, seen, moduleJs, moduleCss);
    modules[key] = { css: moduleCss.filter((file) => !css.includes(file)).map(url), modulepreload: moduleJs.map(url) };
  }
  return { entry: url(entry.file), scripts: [], css: css.map(url), modulepreload: js.map(url), routes, modules };
}

/** Reads a client build's manifest, or explains what to do when there is none. */
export function readManifest(file: string): ViteManifest {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`gosolid[GS405]: the server bundle needs the client build's manifest at ${file}. Build the client environment first; vite build does.`);
  }
  // A Vite manifest is an object of chunks.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(text) as ViteManifest;
}

/** The source of `virtual:gosolid/assets`. */
export const assetsModule = (assets: ClientAssets): string => `export default ${JSON.stringify(assets)};\n`;
