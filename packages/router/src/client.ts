// The `@lunarhue/gosolid/client` entry: `hydrateApp()`, the browser half of
// `createServerEntry()`. It picks up the page the server streamed and runs
// the app as an SPA from then on.
//
// Written with createComponent instead of JSX, like router.ts.
import { hydrate, takeHydrationValue } from "@solidjs/web";
import { createComponent } from "solid-js";
import { createSharedDataCache } from "./cache.js";
import { DataLoadError, hardNavigate } from "./data-client.js";
import { createBrowserHistory, hrefOf, type RouterHistory } from "./history.js";
import type { HeadDescriptor } from "./index.js";
import { browserHistories, BUILD_ID_META, KEPT_FALLBACKS_ID, routeKey, unloadedRoutes } from "./internal.js";
import { matchRoutes, notFoundRoute } from "./match.js";
import { preloadRoute, RouterProvider, RouterView, type ClientRoute, type HotEvents } from "./router.js";
import { createScrollManager } from "./scroll.js";
import { applyTrailingSlash } from "./trailing-slash.js";

/** Settings for `hydrateApp`. */
export interface HydrateAppOptions {
  /** The route table, as `virtual:gosolid/routes` exports it. */
  readonly routes: readonly ClientRoute[];
  /**
   * The app's head, outside every route's, such as `{ titleTemplate: "%s | Acme" }`.
   * See `RouterProviderProps.head`. It must be what the server entry got.
   */
  readonly head?: HeadDescriptor | undefined;
  /** `import.meta.hot`, so a Go server restart in dev reloads the data on screen. */
  readonly hot?: HotEvents | undefined;
  /** The element the server rendered the app into. Defaults to `#app`. */
  readonly root?: Element | undefined;
  /**
   * Hydrate the whole document, as a server entry with the same flag
   * rendered it, instead of `root`. See `ServerEntryOptions.unsafeHydrateDocument`.
   */
  readonly unsafeHydrateDocument?: boolean | undefined;
  /**
   * The middleware redirected a data load a view holds, as it does when the
   * session expires during a navigation, a `useRevalidator()` call or a
   * `retry()`. `location` is a same-origin path such as `/login?next=/x`,
   * and `path` the data path that was turned away. Defaults to an SPA
   * navigation to `location`; pass one to show a sign-in dialog, or to save
   * unsaved input before you navigate yourself.
   */
  readonly onRedirect?: ((location: string, path: string) => void) | undefined;
  /**
   * A data load a view holds ended with an HTTP status, such as 401 or 403,
   * from the same loads as `onRedirect`. The view shows the status in place
   * of the page either way.
   */
  readonly onStatus?: ((status: number, path: string) => void) | undefined;
}

/**
 * `routes` with the modules loaded of every route the server rendered: the
 * page's, and each one a view recorded, whatever history that view follows.
 */
async function loadRendered(routes: readonly ClientRoute[], pathname: string): Promise<readonly ClientRoute[]> {
  const page = matchRoutes(routes, pathname)?.route ?? notFoundRoute(routes);
  const loaded = await Promise.all(
    routes.map(async (route): Promise<readonly ClientRoute[]> => {
      const rendered = takeHydrationValue(routeKey(route.id)) !== undefined;
      const load = (): Promise<readonly ClientRoute[]> => preloadRoute([route], route.id);
      if (route === page) return load();
      // A secondary view whose import fails twice must not keep the page from
      // hydrating. Its route stays lazy, so the view tries the import again.
      return rendered ? load().catch(load).catch(() => (unloadedRoutes.add(route), [route])) : [route];
    }),
  );
  return loaded.flat();
}

// Takes away the fallback of each `<Loading>` boundary the server left to the
// client, with Solid's markers around it. Solid then renders the boundary, or
// what replaces it, in an empty place, whatever is around it. The server entry
// keeps them for this only when a loader failed late, and says so.
function clearKeptFallbacks(): void {
  const kept = document.getElementById(KEPT_FALLBACKS_ID);
  if (kept === null) return;
  kept.remove();
  for (const start of document.querySelectorAll('template[id^="pl-"]')) {
    const range: ChildNode[] = [start];
    let node = start.nextSibling;
    while (node !== null && !(node instanceof Comment && node.data === start.id)) {
      range.push(node);
      node = node.nextSibling;
    }
    if (node === null) continue;
    for (const part of [...range, node]) part.remove();
  }
}

const SKEW_KEY = "__skew";

/** The state of the browser's history entry, as `createBrowserHistory` stamps it. */
function entryState(history: RouterHistory): object {
  const state: unknown = window.history.state;
  if (typeof state === "object" && state !== null && "__idx" in state) return state;
  // The app wrote the entry itself. Its state goes where the router looks for it.
  return { __idx: history.location().idx, usr: state };
}

/**
 * Loads the page in full when the server runs another build, unless it was
 * just loaded for that and still came from the old one, as behind a cache with
 * stale HTML. Loading it again would repeat for good, so the data load fails
 * instead, until the user goes elsewhere.
 *
 * The history entry keeps the build and URL a load is to replace, next to the
 * router's own state. It outlives a reload where the browser blocks storage.
 * A load that brought a new build, or was redirected, matches neither.
 *
 * While a Back prompt is open or the browser is undoing a Back navigation, it
 * may be on a different entry. Return to the displayed page first so the
 * load keeps that entry's state and hash and the entries around it.
 */
function createSkewHandler(history: RouterHistory, buildId: string | undefined): (target: string) => void {
  const markOf = (target: string): string => `${buildId} ${target}`;
  const { [SKEW_KEY]: mark, ...state }: { [SKEW_KEY]?: unknown } = entryState(history);
  const initial = hrefOf(history.location());
  let triedAt = mark === markOf(initial) ? initial : undefined;
  if (mark !== undefined) window.history.replaceState(state, "");
  history.listen(({ location }) => {
    if (hrefOf(location) !== triedAt) triedAt = undefined;
  });
  function reload(target: string): void {
    if (target === triedAt) throw new DataLoadError("network_error", "build mismatch after reload");
    // Mark only the entry we reload. If the browser refuses the mark, stop to avoid a reload loop.
    window.history.replaceState({ ...entryState(history), [SKEW_KEY]: markOf(target) }, "");
    hardNavigate(target);
  }
  return (target) => {
    const back = browserHistories.get(history)?.();
    if (back === undefined) return reload(target);
    // A newer navigation may have won while the browser was returning.
    void back.then(() => reload(hrefOf(history.location()))).catch(console.error);
  };
}

/**
 * Hydrates the app the server rendered: a `<RouterView>` inside
 * `<RouterProvider>`, with the root layout as the page view's first layout,
 * as `createServerEntry` renders it. It reads the build ID from the page, so a `/_data` answer from another build loads the page in full,
 * follows the browser's history with scroll restoration, loads the modules of
 * the route in every view the server rendered so the tree matches the
 * server's, then hydrates and sets `data-hydrated` on `<html>`. Resolves to a function that unmounts the
 * app.
 */
export async function hydrateApp(options: HydrateAppOptions): Promise<() => void> {
  const root = options.unsafeHydrateDocument === true ? document : (options.root ?? document.getElementById("app"));
  if (root === null) throw new Error("gosolid[GS506]: no #app to hydrate");
  const buildId = document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_ID_META}"]`)?.content;
  // Before the route modules load, since they may call href().
  applyTrailingSlash(options.routes);
  const history = createBrowserHistory();
  const cache = createSharedDataCache({ ...(buildId === undefined ? {} : { buildId }), onVersionSkew: createSkewHandler(history, buildId) });
  createScrollManager().attach(history);
  const routes = await loadRendered(options.routes, history.location().pathname);
  // In the same task as the hydration, so the page never shows without them.
  clearKeptFallbacks();
  const dispose = hydrate(
    () =>
      createComponent(RouterProvider, {
        head: options.head,
        hot: options.hot,
        onRedirect: options.onRedirect,
        onStatus: options.onStatus,
        routes,
        cache,
        history,
        get children() {
          return createComponent(RouterView, {});
        },
      }),
    root,
  );
  document.documentElement.dataset["hydrated"] = "true";
  return dispose;
}
