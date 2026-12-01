// The `@lunarhue/solidgo/client` entry: `hydrateApp()`, the browser half of
// `createServerEntry()`. It picks up the page the server streamed and runs
// the app as an SPA from then on.
//
// Written with createComponent instead of JSX, like router.ts.
import { hydrate } from "@solidjs/web";
import { createComponent, type Component } from "solid-js";
import { createSharedDataCache } from "./cache.js";
import { createBrowserHistory } from "./history.js";
import { BUILD_ID_META } from "./internal.js";
import { preloadRoutes, RouterProvider, RouterView, type ClientRoute, type HotEvents } from "./router.js";
import { createScrollManager } from "./scroll.js";

/** Settings for `hydrateApp`. */
export interface HydrateAppOptions {
  /** The route table, as `virtual:solidgo/routes` exports it. */
  readonly routes: readonly ClientRoute[];
  /** What renders inside `<RouterProvider>`. It must be what the server entry rendered. Defaults to a lone `<RouterView>`. */
  readonly app?: Component | undefined;
  /** `import.meta.hot`, so a Go server restart in dev reloads the data on screen. */
  readonly hot?: HotEvents | undefined;
  /** The element the server rendered the app into. Defaults to `#app`. */
  readonly root?: Element | undefined;
}

/**
 * Hydrates the app the server rendered. It reads the build ID from the
 * page, so a `/_data` answer from another build loads the page in full,
 * follows the browser's history with scroll restoration, loads the current
 * route's modules first so the tree matches the server's, then hydrates and
 * sets `data-hydrated` on `<html>`. Resolves to a function that unmounts the
 * app.
 */
export async function hydrateApp(options: HydrateAppOptions): Promise<() => void> {
  const root = options.root ?? document.getElementById("app");
  if (root === null) throw new Error("solidgo: the page has no #app to hydrate.");
  const buildId = document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_ID_META}"]`)?.content;
  const cache = createSharedDataCache(buildId === undefined ? {} : { buildId });
  const history = createBrowserHistory();
  createScrollManager().attach(history);
  const routes = await preloadRoutes(options.routes, history.location().pathname);
  const App = options.app;
  const dispose = hydrate(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        history,
        hot: options.hot,
        get children() {
          return App === undefined ? createComponent(RouterView, {}) : createComponent(App, {});
        },
      }),
    root,
  );
  document.documentElement.dataset["hydrated"] = "true";
  return dispose;
}
