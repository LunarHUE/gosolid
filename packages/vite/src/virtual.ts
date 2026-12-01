// The virtual modules the plugin generates, so an app needs no entry files,
// no route table and no asset wiring of its own:
//
// - `virtual:solidgo/routes`: the route table from the routes folder. The
//   client imports each route lazily, one chunk per module; the server
//   bundle imports them statically, since QuickJS runs one IIFE.
// - `virtual:solidgo/assets`: the URLs the page links, read from the client
//   build's Vite manifest, or Vite's own modules in dev.
// - `virtual:solidgo/entry-client.tsx` and `virtual:solidgo/entry-server.tsx`:
//   the entries used when `src/entry-client.tsx` or `src/entry-server.tsx`
//   doesn't exist.
import { readFileSync } from "node:fs";
import type { ScannedRoutes } from "./routes.js";

/** The route table, generated from the routes folder. */
export const ROUTES_ID = "virtual:solidgo/routes";
/** The browser build's URLs, for the server entry. */
export const ASSETS_ID = "virtual:solidgo/assets";
/** The browser entry used when the app has none. */
export const ENTRY_CLIENT_ID = "virtual:solidgo/entry-client.tsx";
/** The server entry used when the app has none. */
export const ENTRY_SERVER_ID = "virtual:solidgo/entry-server.tsx";

/** Every virtual module the plugin serves. */
export const VIRTUAL_IDS: readonly string[] = [ROUTES_ID, ASSETS_ID, ENTRY_CLIENT_ID, ENTRY_SERVER_ID];

/** The URL a browser loads a virtual module from in dev. */
export const devUrl = (id: string): string => `/@id/__x00__${id}`;

/** One route's chunks and stylesheets. Mirrors `RouteAssets` in `@lunarhue/solidgo/server`. */
export interface RouteAssets {
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
}

/** What `virtual:solidgo/assets` exports. Mirrors `ClientAssets` in `@lunarhue/solidgo/server`. */
export interface ClientAssets {
  readonly entry: string;
  readonly scripts: readonly string[];
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
  readonly routes: { readonly [id: string]: RouteAssets };
}

/** One chunk of a Vite manifest, as far as the plugin reads it. */
export interface ManifestChunk {
  readonly file: string;
  readonly src?: string;
  readonly isEntry?: boolean;
  readonly imports?: readonly string[];
  readonly css?: readonly string[];
}

/** A client build's `.vite/manifest.json`. */
export type ViteManifest = { readonly [key: string]: ManifestChunk };

/**
 * The source of `virtual:solidgo/routes`: `export const routes`, one entry
 * per scanned route with its id, Go pattern, layouts, error modules, the
 * level each error module wraps, and page.
 * `paths` turns a module path relative to the app root into the specifier to
 * import it by. With `lazy`, every module is a `() => import()`.
 *
 * A `page.client.tsx` page is wrapped in `clientOnly()`, without its `data`,
 * which Go never loads for it. The server bundle
 * never imports it and renders an empty page inside its layouts; the browser
 * hydrates that, then mounts the page.
 */
export function routesModule(scanned: ScannedRoutes, paths: (module: string) => string, lazy: boolean): string {
  const names = new Map<string, string>();
  const lines: string[] = [];
  const clientPages = new Set(scanned.routes.filter((route) => route.clientOnly === true).map((route) => route.module));
  if (clientPages.size > 0) lines.push(`import { clientOnly as __clientOnly } from "@lunarhue/solidgo";`);
  const ref = (module: string): string => {
    let name = names.get(module);
    if (name === undefined) {
      name = `m${names.size}`;
      names.set(module, name);
      const spec = JSON.stringify(paths(module));
      if (clientPages.has(module)) {
        lines.push(
          lazy
            ? `const ${name} = () => import(${spec}).then(async (m) => { const page = __clientOnly(() => Promise.resolve(m)); await page.preload(); return { ...m, default: page, data: undefined }; });`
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
    const errors = route.errors.map(ref).join(", ");
    const page = ref(route.module);
    const levels = route.errorLevels.join(", ");
    return `  { id: ${JSON.stringify(route.id)}, path: ${JSON.stringify(route.path)}, layouts: [${layouts}], errors: [${errors}], errorLevels: [${levels}], page: ${page} },`;
  });
  return [...lines, "export const routes = [", ...entries, "];", ""].join("\n");
}

/** The modules an app may add next to its routes folder. */
export interface AppModules {
  /** `src/root.tsx`, as an import specifier, if it exists. */
  readonly root?: string | undefined;
  /** `src/app.tsx`, as an import specifier, if it exists. */
  readonly app?: string | undefined;
}

/** The source of `virtual:solidgo/entry-client.tsx`. `devConsole` adds the dev console import. */
export function entryClientModule(modules: AppModules, devConsole: string | undefined): string {
  return [
    ...(devConsole === undefined ? [] : [`import ${JSON.stringify(devConsole)};`]),
    `import { hydrateApp } from "@lunarhue/solidgo/client";`,
    `import { routes } from ${JSON.stringify(ROUTES_ID)};`,
    ...(modules.app === undefined ? [] : [`import App from ${JSON.stringify(modules.app)};`]),
    `hydrateApp({ routes${modules.app === undefined ? "" : ", app: App"}, hot: import.meta.hot });`,
    "",
  ].join("\n");
}

/** The source of `virtual:solidgo/entry-server.tsx`. */
export function entryServerModule(modules: AppModules): string {
  const options = ["routes", "assets", ...(modules.root === undefined ? [] : ["root: Root"]), ...(modules.app === undefined ? [] : ["app: App"])];
  return [
    `import { createServerEntry } from "@lunarhue/solidgo/server";`,
    `import { routes } from ${JSON.stringify(ROUTES_ID)};`,
    `import assets from ${JSON.stringify(ASSETS_ID)};`,
    ...(modules.root === undefined ? [] : [`import Root from ${JSON.stringify(modules.root)};`]),
    ...(modules.app === undefined ? [] : [`import App from ${JSON.stringify(modules.app)};`]),
    `createServerEntry({ ${options.join(", ")} });`,
    "",
  ].join("\n");
}

/** The assets in dev: Vite's client, then the entry, both served by Vite. */
export function devAssets(entry: string): ClientAssets {
  return { entry, scripts: ["/@vite/client"], css: [], modulepreload: [], routes: {} };
}

// The files a chunk and everything it imports statically need, each once.
function collect(manifest: ViteManifest, key: string, seen: Set<string>, js: string[], css: string[]): void {
  if (seen.has(key)) return;
  seen.add(key);
  const chunk = manifest[key];
  if (chunk === undefined) return;
  js.push(chunk.file);
  css.push(...(chunk.css ?? []));
  for (const imported of chunk.imports ?? []) collect(manifest, imported, seen, js, css);
}

/**
 * The assets of a production build, from its Vite manifest: the entry, its
 * stylesheets and the chunks it imports, and for each route the chunks and
 * stylesheets of its layouts, error modules and page that the entry doesn't
 * already load. Every URL starts with `base`.
 */
export function buildAssets(manifest: ViteManifest, base: string, scanned: ScannedRoutes | undefined): ClientAssets {
  const entryKey = Object.keys(manifest).find((key) => manifest[key]?.isEntry === true);
  const entry = entryKey === undefined ? undefined : manifest[entryKey];
  if (entryKey === undefined || entry === undefined) throw new Error("solidgo: the client build's manifest has no entry chunk.");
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
    routes[route.id] = { css: routeCss.map(url), modulepreload: routeJs.map(url) };
  }
  return { entry: url(entry.file), scripts: [], css: css.map(url), modulepreload: js.map(url), routes };
}

/** Reads a client build's manifest, or explains what to do when there is none. */
export function readManifest(file: string): ViteManifest {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new Error(`solidgo: the server bundle needs the client build's manifest at ${file}. Build the client environment first; vite build does.`);
  }
  // A Vite manifest is an object of chunks.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(text) as ViteManifest;
}

/** The source of `virtual:solidgo/assets`. */
export const assetsModule = (assets: ClientAssets): string => `export default ${JSON.stringify(assets)};\n`;
