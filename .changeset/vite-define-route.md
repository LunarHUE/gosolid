---
"@lunarhue/solidgo-vite": minor
---

routes.json reads `route.meta` and `route.data` from each page and layout, as `defineRoute` returns them. A module that still exports `meta` or `data` on its own fails the build with a pointer to `defineRoute`, so an auth rule is never dropped without a word. `RouteModuleExports` has `route` in place of `meta` and `data`. The generated `PageProps`, `LayoutProps` and `RouteRegistry` infer from `typeof Page.route`.
