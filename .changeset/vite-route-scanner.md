---
"@lunarhue/gosolid-vite": minor
---

Scan `src/routes/` for file routes. `scanRoutes` reads `page`, `layout`, `error` and `not-found` files, leaves route groups like `(authed)/` out of the URL, and turns `[id]` into `{id}` and `[...path]` into `{path...}`. It throws when two routes would conflict under Go's `net/http` rules, or when a splat isn't the last segment. `buildRouteManifest` turns the scan into `routes.json`, merging each route's layout `meta` into its own and checking `data` descriptors. The plugin scans on `buildStart` and exposes the result as `api.routes()`. Its `api` type is now `GoSolidPluginApi`.
