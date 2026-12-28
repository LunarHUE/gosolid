---
"@lunarhue/gosolid": patch
---

When middleware reads a query parameter that loaders omit, navigating to another value could leave the previous page's server-rendered data and context visible. The router now keeps those results with the page query that produced them, for the page and for drawers and other views beside it. On a route with middleware, the first change to such a parameter after a page load asks `/_data` once. A route whose `meta` has only keys declared with `app.AllowClientMeta` keeps its data, if the not-found page has no middleware either. Client data requests still send only the parameters loaders read.

When the import of a drawer's route fails while the page loads, `hydrateApp` tries it once more before it hydrates. If that fails too, the page hydrates without the drawer, whose server-rendered HTML stays until its route loads or the drawer closes. It used to stay beside the drawer's new content, and after the drawer had closed.

A custom `SharedDataCache` has to honor the new `fullPath` argument of `seed` and option of `acquire` and `prefetch`, or ignore a `seed` that has one.
