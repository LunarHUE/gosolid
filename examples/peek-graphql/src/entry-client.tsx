// The browser entry. The one @lunarhue/solidgo-vite generates calls
// hydrateApp(); this one does the same steps with two changes for peeks:
// it loads the modules of every peek in ?p= before hydrating, since the
// server rendered those too, and its scroll manager leaves the page where
// it is when only ?p= changes.
import { createBrowserHistory, createScrollManager, type HistoryLocation } from "@lunarhue/solidgo";
import { createSharedDataCache, preloadRoutes, RouterProvider } from "@lunarhue/solidgo/router";
import { hydrate } from "@solidjs/web";
import { routes } from "virtual:solidgo/routes";
import App from "./app.tsx";
import { peekPaths, splitPath, withPeeks } from "./peek.ts";

const pageOf = (location: HistoryLocation): string => withPeeks(location, []);

async function start(): Promise<void> {
  const root = document.getElementById("app");
  if (root === null) throw new Error("peek-graphql: the page has no #app.");
  // <Head /> writes the build ID, so a /_data answer from another build loads the page in full.
  const buildId = document.querySelector<HTMLMetaElement>('meta[name="solidgo-build-id"]')?.content;
  const cache = createSharedDataCache(buildId === undefined ? {} : { buildId });
  const history = createBrowserHistory();
  createScrollManager({ shouldScroll: (update) => pageOf(update.location) !== pageOf(update.previous) }).attach(history);

  const { pathname, search } = history.location();
  let ready = await preloadRoutes(routes, pathname);
  for (const path of peekPaths(search)) ready = await preloadRoutes(ready, splitPath(path).pathname);

  hydrate(
    () => (
      <RouterProvider routes={ready} cache={cache} history={history} hot={import.meta.hot}>
        <App />
      </RouterProvider>
    ),
    root,
  );
  document.documentElement.dataset["hydrated"] = "true";
}

void start();
