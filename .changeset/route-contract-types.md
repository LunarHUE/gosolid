---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

A page can export a `RouteContract` type for the input it takes and the result it gives back, and `RouteContract<R>` reads it for any route id. Your app can then type both ends of an interaction, such as an edit form opened in a drawer, without a second table of routes. The fields are your own, and a page without a contract gives `undefined`. Contracts are types only, so bundles and `routes.json` don't change.

`./$types` in a page's folder now has `RouteId`, the id of that page.
