---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

`cap("site.info")` no longer needs `{}` when the capability takes no input, as with `gosolid.NewLoaderNoInput`. Passing `search` to a route without `route.search` now fails with a type error that names `RouteHasNoSearchSchema`, and the hover text on `RouteId` says to link an optional catch-all by its full id, such as `"/docs/[[...slug]]"`.
