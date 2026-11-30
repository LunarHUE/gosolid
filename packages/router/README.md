# @lunarhue/solidgo

The Solid 2 side of SolidGo: route authoring helpers, the types that describe the contract with the Go server, and (soon) the client router.

This is a 0.1 skeleton. The authoring helpers and contract types are in place. The router itself, `<Link>`, `<RouterView>` and the `/_data` client are not written yet.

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

The package ships ESM only.
