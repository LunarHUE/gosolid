// The `@lunarhue/gosolid/server` entry: what the server bundle needs to
// answer Go's QuickJS runtime. `createServerEntry()` installs `__render`,
// which starts each view's loaders, streams the page with `renderToStream`
// and hands the HTML back to Go. `<Head>`, `<Outlet>` and `<Scripts>` are the
// pieces an app's `src/root.tsx` puts in its own `<html>`.
//
// Written with createComponent instead of JSX, like router.ts.
import { Dynamic, Hydration, HydrationScript, NoHydration, renderToStream, type JSX } from "@solidjs/web";
import { createComponent, createContext, merge, useContext, type Component } from "solid-js";
import { createSharedDataCache } from "./cache.js";
import { createMemoryHistory } from "./history.js";
import type { HeadDescriptor, JsonValue } from "./index.js";
import { BUILD_ID_META, dataSearch, routeData, type Descriptors } from "./internal.js";
import { matchRoutes, notFoundRoute } from "./match.js";
import { preloadRoute, RouterProvider, RouterView, type ClientRoute, type RouteModuleSource, type ServerRoute } from "./router.js";

export { BUILD_ID_META } from "./internal.js";

/** The assets of one route: its chunks and their CSS. */
export interface RouteAssets {
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
}

/**
 * The browser build as the page links it, which `virtual:gosolid/assets`
 * exports. A production build reads it from the client build's Vite
 * manifest; dev points at Vite's own modules.
 */
export interface ClientAssets {
  /** The browser entry's URL. */
  readonly entry: string;
  /** Module scripts that go before the entry, such as `/@vite/client` in dev. */
  readonly scripts: readonly string[];
  /** The entry's stylesheets. */
  readonly css: readonly string[];
  /** The entry and the chunks it imports. */
  readonly modulepreload: readonly string[];
  /** Each route's own chunks and stylesheets, by route id, beyond the entry's. */
  readonly routes: { readonly [id: string]: RouteAssets };
}

/** One view Go asks to render. A plain page load has one, named `page`. */
export interface RenderView {
  readonly name: string;
  readonly path: string;
}

/** The route Go matched for one view: its id, or `""` when nothing matched and there is no not-found route, and its params. */
export type RenderRoute = ServerRoute;

/** What Go passes to `__render`. */
export interface RenderRequest {
  /** The request path and query, such as `/machines/m1?tab=logs`. */
  readonly url: string;
  readonly buildId: string;
  readonly views: readonly RenderView[];
  /** The middleware context of each view, in the order of `views`. */
  readonly contexts?: readonly ({ readonly [name: string]: unknown } | null)[] | null;
  /**
   * The route Go matched for each view, in the order of `views`. The
   * render shows that route and loads its data with `__goFetch(view, key)`
   * rather than matching the path again.
   */
  readonly routes?: readonly RenderRoute[] | null | undefined;
}

/** The functions Go's QuickJS prelude defines, and `__render`, which the entry adds. */
export interface ServerHost {
  __render?: (req: RenderRequest) => void;
  __hostWrite(chunk: string): void;
  __hostDone(error?: unknown): void;
  /**
   * Loads the data that `views[view]`'s route declares under `key`. Go
   * picks the capability and its input from its own routes.json.
   */
  __goFetch(view: number, key: string): Promise<JsonValue>;
}

/** Settings for `createServerEntry`. */
export interface ServerEntryOptions {
  /** The route table, as `virtual:gosolid/routes` exports it. */
  readonly routes: readonly ClientRoute[];
  /** The browser build, as `virtual:gosolid/assets` exports it. */
  readonly assets: ClientAssets;
  /**
   * The document: `src/root.tsx`'s default export, which renders `<html>`
   * with `<Head>`, `<Outlet>` and `<Scripts>` in it. Defaults to a plain
   * document with those three.
   */
  readonly root?: Component | undefined;
  /**
   * What renders inside `<RouterProvider>`: `src/app.tsx`'s default export.
   * Defaults to a lone `<RouterView>`. The client entry must render the same.
   */
  readonly app?: Component | undefined;
  /**
   * The app's head, outside every route's, such as `{ titleTemplate: "%s | Acme" }`.
   * See `RouterProviderProps.head`. The client entry must pass the same one.
   */
  readonly head?: HeadDescriptor | undefined;
  /** Where the host functions are. Defaults to `globalThis`, which is what QuickJS gives. */
  readonly host?: ServerHost;
}

interface DocumentState {
  readonly buildId: string;
  readonly assets: ClientAssets;
  /** The id of the route the first view shows, for its assets. */
  readonly route: string | undefined;
  readonly app: () => JSX.Element;
}

const DocumentContext = createContext<DocumentState | undefined>(undefined);

function useDocument(part: string): DocumentState {
  const doc = useContext(DocumentContext);
  if (doc === undefined) throw new Error(`gosolid[GS507]: <${part}> must be inside createServerEntry's document`);
  return doc;
}

// Dynamic's props are generic over the tag.
function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

const unique = (items: readonly string[]): string[] => [...new Set(items)];

/**
 * The tags GoSolid needs in `<head>`: charset, viewport, the build ID the
 * client checks `/_data` answers against, Solid's hydration script, the
 * stylesheets of the entry and the route, and a `<link rel="modulepreload">`
 * for each chunk the page will import, so the browser fetches them side by
 * side instead of one import at a time.
 */
export function Head(): JSX.Element {
  const doc = useDocument("Head");
  const route = doc.route === undefined ? undefined : doc.assets.routes[doc.route];
  const css = unique([...doc.assets.css, ...(route?.css ?? [])]);
  const preload = unique([...doc.assets.modulepreload, ...(route?.modulepreload ?? [])]);
  return [
    el("meta", { charset: "utf-8" }),
    el("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }),
    el("meta", { name: BUILD_ID_META, content: doc.buildId }),
    createComponent(HydrationScript, {}),
    ...css.map((href) => el("link", { rel: "stylesheet", href })),
    ...preload.map((href) => el("link", { rel: "modulepreload", href })),
  ];
}

/** The app: `<div id="app">`, which the client entry hydrates. */
export function Outlet(): JSX.Element {
  const doc = useDocument("Outlet");
  return el("div", {
    id: "app",
    get children() {
      return createComponent(Hydration, {
        get children() {
          return doc.app();
        },
      });
    },
  });
}

/** The browser entry's `<script type="module">`, and any script it needs first. */
export function Scripts(): JSX.Element {
  const { assets } = useDocument("Scripts");
  return [...assets.scripts, assets.entry].map((src) => el("script", { type: "module", src }));
}

function DefaultRoot(): JSX.Element {
  return el("html", {
    lang: "en",
    get children() {
      return [
        el("head", {
          get children() {
            return createComponent(Head, {});
          },
        }),
        el("body", {
          get children() {
            return [createComponent(Outlet, {}), createComponent(Scripts, {})];
          },
        }),
      ];
    },
  });
}

const pathOf = (path: string): string => path.replace(/[?#].*$/s, "");
const searchOf = (url: string): string => /^[^?#]*(\?[^#]*)?/s.exec(url)?.[1] ?? "";
const dataOf = (source: RouteModuleSource | undefined): Descriptors | undefined => (typeof source === "object" ? source.route?.data : undefined);

/**
 * Installs `__render` on the host for Go's QuickJS runtime, and returns it.
 * Each call takes the route Go matched for each view, starts every loader
 * of those routes through `__goFetch(view, key)` side by side, and streams
 * the page:
 * `<!DOCTYPE html>`, then the root document with the app inside
 * `<RouterProvider>`. A loader read outside `<Loading>` holds the shell
 * until its value is in; one inside streams its fragment later.
 */
export function createServerEntry(options: ServerEntryOptions): (req: RenderRequest) => void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const host = options.host ?? (globalThis as unknown as ServerHost);
  const Root = options.root ?? DefaultRoot;
  const App = options.app;

  async function render(req: RenderRequest): Promise<void> {
    const views = req.views.length > 0 ? req.views : [{ name: "page", path: pathOf(req.url) }];
    // Go matched each view's path. Without its answer, as in a test with
    // no routes.json, match here.
    let routes = options.routes;
    const targets = views.map((view, index): ClientRoute | undefined => {
      const id = req.routes?.[index]?.id;
      if (id !== undefined) return id === "" ? undefined : routes.find((route) => route.id === id);
      const path = pathOf(view.path);
      return matchRoutes(routes, path)?.route ?? notFoundRoute(routes);
    });
    for (const target of unique(targets.filter((t) => t !== undefined).map((t) => t.id))) {
      routes = await preloadRoute(routes, target);
    }

    // The page's and its layouts' loaders all start at once. Each asks Go
    // for a view's data by key; Go binds the inputs, so the view on the
    // request's own path reads the request's query. The cache key is the
    // one the view computes, its path plus the query params the data reads.
    const cache = createSharedDataCache();
    const streamed = new Set<string>();
    for (const [index, view] of views.entries()) {
      const id = targets[index]?.id;
      const route = id === undefined ? undefined : routes.find((r) => r.id === id);
      if (route === undefined) continue;
      const path = pathOf(view.path);
      const search = path === pathOf(req.url) ? searchOf(req.url) : "";
      const data = routeData(route.data ?? dataOf(route.page), (route.layouts ?? []).map(dataOf));
      const cacheKey = path + dataSearch(data, search);
      if (streamed.has(cacheKey)) continue;
      streamed.add(cacheKey);
      const fetches: Record<string, Promise<JsonValue>> = {};
      for (const key of Object.keys(data)) fetches[key] = host["__goFetch"](index, key);
      cache.stream(cacheKey, fetches);
    }

    // Each view renders the route Go matched for its path, not one the
    // router finds by matching again.
    const serverRoutes = new Map<string, ServerRoute>();
    for (const [index, view] of views.entries()) {
      const matched = req.routes?.[index];
      if (matched !== undefined) serverRoutes.set(pathOf(view.path), matched);
    }
    const doc: DocumentState = {
      buildId: req.buildId,
      assets: options.assets,
      route: targets[0]?.id,
      app: () =>
        createComponent(RouterProvider, {
          routes,
          cache,
          history: createMemoryHistory([req.url]),
          serverRoutes,
          context: req.contexts?.[0] ?? undefined,
          head: options.head,
          get children() {
            return App === undefined ? createComponent(RouterView, {}) : createComponent(App, {});
          },
        }),
    };
    const stream = renderToStream(() =>
      createComponent(NoHydration, {
        get children() {
          return createComponent(DocumentContext, {
            value: doc,
            get children() {
              return createComponent(Root, {});
            },
          });
        },
      }),
    );
    // Without a doctype the browser renders in quirks mode.
    host["__hostWrite"]("<!DOCTYPE html>");
    stream.pipe({ write: (chunk) => host["__hostWrite"](chunk), end: () => host["__hostDone"]() });
  }

  const entry = (req: RenderRequest): void => {
    render(req).catch((error: unknown) => host["__hostDone"](error));
  };
  host["__render"] = entry;
  return entry;
}
