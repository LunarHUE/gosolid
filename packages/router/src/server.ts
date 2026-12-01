// The `@lunarhue/solidgo/server` entry: what the server bundle needs to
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
import type { JsonValue } from "./index.js";
import { BUILD_ID_META, dataSearch, resolveInput, routeData, type Descriptors } from "./internal.js";
import { matchRoutes, notFoundRoute } from "./match.js";
import { preloadRoutes, RouterProvider, RouterView, type ClientRoute, type RouteModuleSource } from "./router.js";

export { BUILD_ID_META } from "./internal.js";

/** The assets of one route: its chunks and their CSS. */
export interface RouteAssets {
  readonly css: readonly string[];
  readonly modulepreload: readonly string[];
}

/**
 * The browser build as the page links it, which `virtual:solidgo/assets`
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

/** What Go passes to `__render`. */
export interface RenderRequest {
  /** The request path and query, such as `/machines/m1?tab=logs`. */
  readonly url: string;
  readonly buildId: string;
  readonly views: readonly RenderView[];
  /** The middleware context of each view, in the order of `views`. */
  readonly contexts?: readonly ({ readonly [name: string]: unknown } | null)[] | null;
}

/** The functions Go's QuickJS prelude defines, and `__render`, which the entry adds. */
export interface ServerHost {
  __render?: (req: RenderRequest) => void;
  __hostWrite(chunk: string): void;
  __hostDone(error?: unknown): void;
  __goFetch(name: string, input: JsonValue): Promise<JsonValue>;
}

/** Settings for `createServerEntry`. */
export interface ServerEntryOptions {
  /** The route table, as `virtual:solidgo/routes` exports it. */
  readonly routes: readonly ClientRoute[];
  /** The browser build, as `virtual:solidgo/assets` exports it. */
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
  if (doc === undefined) throw new Error(`solidgo: <${part}> renders only inside the document createServerEntry renders.`);
  return doc;
}

// Dynamic's props are generic over the tag.
function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

const unique = (items: readonly string[]): string[] => [...new Set(items)];

/**
 * The tags SolidGo needs in `<head>`: charset, viewport, the build ID the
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
const dataOf = (source: RouteModuleSource | undefined): Descriptors | undefined => (typeof source === "object" ? source.data : undefined);

/**
 * Installs `__render` on the host for Go's QuickJS runtime, and returns it.
 * Each call matches the request's views, starts every loader of their
 * routes through `__goFetch` side by side, and streams the page:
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
    const paths = unique(views.map((view) => pathOf(view.path)));
    let routes = options.routes;
    for (const path of paths) routes = await preloadRoutes(routes, path);

    // The page's and its layouts' loaders all start at once. The view on the
    // request's own path reads the request's query; the cache key is the one
    // the view computes, its path plus the query params the data reads.
    const cache = createSharedDataCache();
    for (const path of paths) {
      // A path nothing matches renders the not-found route, inside layouts
      // whose data loads the same way.
      const missing = notFoundRoute(routes);
      const found = matchRoutes(routes, path) ?? (missing === undefined ? undefined : { route: missing, params: {} });
      if (found === undefined) continue;
      const search = path === pathOf(req.url) ? searchOf(req.url) : "";
      const data = routeData(found.route.data ?? dataOf(found.route.page), (found.route.layouts ?? []).map(dataOf));
      const fetches: Record<string, Promise<JsonValue>> = {};
      for (const [key, descriptor] of Object.entries(data)) {
        fetches[key] = host["__goFetch"](descriptor.capability, resolveInput(descriptor, found.params, search));
      }
      cache.stream(path + dataSearch(data, search), fetches);
    }

    const first = paths[0] ?? "/";
    const doc: DocumentState = {
      buildId: req.buildId,
      assets: options.assets,
      route: (matchRoutes(routes, first)?.route ?? notFoundRoute(routes))?.id,
      app: () =>
        createComponent(RouterProvider, {
          routes,
          cache,
          history: createMemoryHistory([req.url]),
          context: req.contexts?.[0] ?? undefined,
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
