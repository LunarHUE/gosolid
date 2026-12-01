# @lunarhue/solidgo

The Solid 2 side of SolidGo: route authoring helpers, the types that describe the contract with the Go server, and (soon) the client router.

This is a 0.1 skeleton. The authoring helpers, contract types and history are in place. The router itself, `<Link>`, `<RouterView>` and the `/_data` client are not written yet.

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
