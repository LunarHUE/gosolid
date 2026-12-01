# @lunarhue/solidgo

The Solid 2 side of SolidGo: route authoring helpers, the types that describe the contract with the Go server, and the client router.

This is a 0.1 release. The root entry has the authoring helpers, contract types, history and `href()`. `@lunarhue/solidgo/data` has the `/_data` client, and `@lunarhue/solidgo/router` has `<RouterProvider>`, `<RouterView>` and `<Link>`.

```sh
bun add @lunarhue/solidgo solid-js @solidjs/web valibot
```

```tsx
// src/routes/(authed)/machines/[id]/page.tsx
import { cap, defineData, defineMeta, param } from "@lunarhue/solidgo";

export const meta = defineMeta({ auth: { session: "required" } });

export const data = defineData({
  summary: cap("machine.get", { id: param("id") }),
});
```

`cap` only accepts capabilities the Go app registered, with the input types Go declared. `go generate` writes those into `capabilities.gen.ts` by augmenting `ServerCapabilities` and `ServerMiddleware`. Apps add their own route metadata by augmenting `AppMeta`:

```ts
declare module "@lunarhue/solidgo" {
  interface AppMeta {
    peek?: { surface: "peek" | "page" };
  }
}
```

## Views and links

`<RouterProvider>` holds the routes and a data cache. Each `<RouterView>` follows its own history and renders its route's layouts and page as an ordinary Solid subtree, so `useContext()` works inside it as anywhere else. A background page and a peek are two views over two histories, sharing one cache:

```tsx
import { createBrowserHistory } from "@lunarhue/solidgo";
import { createSharedDataCache, Link, RouterProvider, RouterView } from "@lunarhue/solidgo/router";

const cache = createSharedDataCache();

<RouterProvider routes={routes} cache={cache} hot={import.meta.hot}>
  <RouterView name="page" history={createBrowserHistory()} />
  <RouterView name="peek" history={peekHistory} skipLayout />
</RouterProvider>;

<Link to="/machines/[id]" params={{ id: "m1" }} preload="intent">m1</Link>;
```

The cache keeps one `/_data` load per pathname. When the page moves to the path the peek shows, it renders from the peek's data without a request. An entry nobody shows stays fresh for `ttl` (10 seconds by default), which is also what `preload="intent"` fills on pointer enter or focus. With `hot={import.meta.hot}`, a Go server restart in dev reloads the data on screen.

`href()`, `<Link>` and `useNavigate()` take a route id from `RouteRegistry`, which the Vite plugin generates. A route with params won't compile without them:

```ts
import { href } from "@lunarhue/solidgo";

href("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" } }); // "/machines/m1?tab=logs"
```

`defineClientCapability` hooks a client cache into a capability. `hydrate` gets each value the server sent, and `subscribe` takes the key over on the client:

```ts
import { defineClientCapability } from "@lunarhue/solidgo";

defineClientCapability("graphql", {
  hydrate(input, payload) { graphcache.seed(input, payload); },
  subscribe(input) { return api.createQuery(input); },
});
```

## History

The router keeps its own history over the browser's. Each entry gets a `__idx` in `history.state`, so the router knows how far Back or Forward went and can save scroll positions per entry.

```ts
import { createBrowserHistory, createScrollManager } from "@lunarhue/solidgo";

const history = createBrowserHistory();

// Ask before leaving a form with unsaved changes. A guard may return a promise,
// for example from a custom dialog.
const stopGuarding = history.guardLeave(() => !form.dirty() || confirm("Discard your changes?"));

createScrollManager({
  onNavigate: () => document.querySelector("h1")?.focus(),
}).attach(history);
```

A guard that returns false blocks `push` and `replace`, and undoes Back and Forward with `history.go(previous - next)`. While any guard is registered, the browser also asks before the tab closes. The scroll manager puts the page back where it was on Back and Forward and starts a push at the top or the `#hash` target. A peek view passes `disabled: true`, or a `shouldScroll` hook, so opening it doesn't move the page behind it. `createMemoryHistory` does the same without a window, for server rendering and tests.

The package ships ESM only.
