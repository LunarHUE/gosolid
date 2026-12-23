// The `@lunarhue/gosolid/client` entry: `hydrateApp()`, the browser half of
// `createServerEntry()`. It picks up the page the server streamed and runs
// the app as an SPA from then on.
//
// Written with createComponent instead of JSX, like router.ts.
import { hydrate, takeHydrationValue } from "@solidjs/web";
import { createComponent } from "solid-js";
import { createSharedDataCache } from "./cache.js";
import { createBrowserHistory } from "./history.js";
import type { HeadDescriptor } from "./index.js";
import { BUILD_ID_META, routeKey } from "./internal.js";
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
      if (route === page) return preloadRoute([route], route.id);
      // A secondary view whose import fails must not keep the page from
      // hydrating. Its route stays lazy, so the view tries the import again.
      return rendered ? preloadRoute([route], route.id).catch(() => [route]) : [route];
    }),
  );
  return loaded.flat();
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
  const cache = createSharedDataCache(buildId === undefined ? {} : { buildId });
  // Before the route modules load, since they may call href().
  applyTrailingSlash(options.routes);
  const history = createBrowserHistory();
  createScrollManager().attach(history);
  const routes = await loadRendered(options.routes, history.location().pathname);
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
