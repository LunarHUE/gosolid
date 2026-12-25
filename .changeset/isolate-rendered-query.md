---
"@lunarhue/gosolid": patch
---

When middleware reads a query parameter that loaders omit, navigating to another value could leave the previous page's server-rendered data and context visible. The router now keeps those results with the page query that produced them, for the page and for drawers and other views beside it. On a route with `meta`, the first change to such a parameter after a page load asks `/_data` once. Client data requests still send only the parameters loaders read.

A custom `SharedDataCache` has to honor the new `fullPath` argument of `seed` and option of `acquire` and `prefetch`, or ignore a `seed` that has one.
