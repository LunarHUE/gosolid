---
"@lunarhue/gosolid-vite": patch
---

The dev server builds `ssr.js` per route. `/__gosolid/ssr.js?route=<id>`, with one `route` parameter per route a render shows, bundles only those routes, their layouts and error modules, and the not-found route. Go's dev mode asks for that bundle and keeps one runtime per set of routes, built the first time it renders after a change. Plain `/__gosolid/ssr.js` still bundles every route. The dev server no longer builds the whole `ssr.js` at startup or with each new `routes.json`. On `examples/basic` with 100 extra routes, the first server render's bundle build drops from about 1.2s to 0.65s and the rebuild after an edit from about 650ms to 350ms.
