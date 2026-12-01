---
"@lunarhue/solidgo-vite": minor
---

Generate route types. The plugin now writes `.solidgo/routes.gen.d.ts`, which adds every page route to `RouteRegistry` by id with its `params` and `search`, and a `.solidgo/types/<folder>/$types.d.ts` per route folder with `PageProps`, `LayoutProps` or `NotFoundProps`. A page's `context` comes from the `meta` of the page and the layouts above it, typed from `ServerMiddleware`. Add `src/routes` and `.solidgo/types` to `rootDirs` so `import type { PageProps } from "./$types"` resolves. Files are rewritten only when their content changes, the dev server regenerates them when routes are added or removed, and stale `$types.d.ts` files are deleted. `generateRouteTypes` and `writeRouteTypes` are exported for tools outside Vite.
