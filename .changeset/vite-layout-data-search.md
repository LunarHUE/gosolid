---
"@lunarhue/solidgo-vite": minor
---

routes.json carries each layout's `data` export in the data of every route under it, keyed `$layout[i].key` by the layout's index in `layouts`, and keeps `{ $search }` inputs from `search()`. Data keys starting with `$` are reserved and fail the build. The generated `LayoutProps` has `data: InferData<typeof Layout>`, the reads of the layout's own keys.
