---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

`RouteMeta<R>` gives the type of a route's merged `route.meta`, with literal values, for any route id. It follows the merge in `routes.json` and `useRouteMeta()`: a page's key replaces its layouts', a key left out inherits, and a key nobody sets isn't in the type. A wrapper around `<Link>` or `navigate` can use it to accept only the routes whose meta opts in. `InferMeta` does the same for a list of route modules.

The generated `routes.gen.d.ts` imports new types from `@lunarhue/gosolid`, so upgrade it together with `@lunarhue/gosolid-vite`.
