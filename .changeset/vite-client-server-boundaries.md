---
"@lunarhue/solidgo-vite": minor
---

Keep browser code out of `ssr.js` and server code out of the browser. A static import of a `*.client.ts(x)` module from the server bundle or a route module fails the build or dev request with a message pointing at `clientOnly()`, `if (!isServer)` and `page.client.tsx`; a dynamic one that the bundler can't drop fails the build. An import of a `*.server.ts(x)` module, `src/root.tsx` or the server entry from the browser fails the same way. `import type` crosses either way. In the server bundle the plugin removes the loader from each `clientOnly()` call, so its module never enters `ssr.js`.

A folder can hold `page.client.tsx` in place of `page.tsx` for a page only the browser renders. The server bundle never imports it and renders the route's layouts around an empty page; the browser mounts the page after hydration. routes.json takes the route's `meta` from its layouts, so Go middleware still guards it, and the generated `PageProps` give it no `data`. `ScannedRoute` has `clientOnly: true` for such a route.
