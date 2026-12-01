---
"@lunarhue/solidgo": minor
---

Smaller browser bundles. Breaking before 0.1:

- `createBrowserHistory`, `createMemoryHistory`, `createScrollManager` and their types moved from `@lunarhue/solidgo` to `@lunarhue/solidgo/router`. The root entry keeps only route authoring and contract types, and drops from 2.97 kB to 1.04 kB.
- A route's `search` export and `useSearchParam` take any synchronous [Standard Schema v1](https://standardschema.dev) schema: Valibot, Zod, ArkType or your own. `valibot` is no longer a peer dependency.
- A status page's default title is the bare code, such as `403`, instead of `403 Forbidden`.
- The `/_data` reader checks only what the client relies on: a known frame type, a data frame's key, and a same-origin redirect. The contract tests still hold the Go server to the exact frame shapes.
