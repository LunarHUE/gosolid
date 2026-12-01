// The browser entry. It hydrates the page the server streamed and runs the
// app as an SPA from then on.
import { createBrowserHistory, createScrollManager } from "@lunarhue/solidgo";
import { createSharedDataCache } from "@lunarhue/solidgo/router";
import { hydrate } from "@solidjs/web";
import { App } from "./app.tsx";
import { BUILD_ID_META } from "./document.ts";
import { routesFor } from "./routes.ts";

const root = document.getElementById("app");
if (root === null) throw new Error("basic: the page has no #app");

// A /_data response from another build loads the page in full, so the new
// build serves it.
const buildId = document.querySelector<HTMLMetaElement>(`meta[name="${BUILD_ID_META}"]`)?.content;
const cache = createSharedDataCache(buildId === undefined ? {} : { buildId });
const history = createBrowserHistory();
createScrollManager().attach(history);

// The server rendered the current route with its modules loaded, so load
// them before hydrating.
const routes = await routesFor(location.pathname);
hydrate(() => <App routes={routes} cache={cache} history={history} />, root);
document.documentElement.dataset["hydrated"] = "true";
