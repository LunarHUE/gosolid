---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

Layouts can read the matched page's `route.meta`. `useRouteMeta()` returns the meta of the route's layouts and page merged the way routes.json merges it, typed from `AppMeta` and your middleware rules, so an `(auth)` layout can title its card from `meta().frame?.title` on each page. `useRouteMatches()` lists the layouts and page outermost first, each with its own meta, and `ViewHandle` gains `matches` and `meta`. Both work in server renders and hydration and update on navigation. `virtual:gosolid/routes` now names each layout by its file in `layoutIds`, and leaves a `page.client.tsx` page's meta out in the browser too.
