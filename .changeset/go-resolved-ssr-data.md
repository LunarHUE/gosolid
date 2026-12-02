---
"@lunarhue/gosolid": patch
---

Server rendering asks Go for data by view and key. `createServerEntry` calls `__goFetch(view, key)` and renders the route Go matched for each view (`RenderRequest.routes`) instead of matching the path again. Go picks the capability and binds its input from its own `routes.json`, so the SSR bundle can no longer name a capability or pass an input.

Go middleware now returns a server value and a client value, `Middleware[R, S, C]`. Only the client value reaches `props.context` and the `/_data` context frame. A middleware whose client type is `NoClient` adds nothing to the context, and `InferContext` leaves it out.

A `/_data` request that middleware denies is now a single `redirect` or `status` frame, with no `match` frame before it.
