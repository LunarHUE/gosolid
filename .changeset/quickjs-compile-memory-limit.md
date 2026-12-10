---
"@lunarhue/gosolid": patch
---

The Go module's QuickJS engine compiles `ssr.js` in a throwaway engine allowed 256 MiB, or `quickjs.Limits.MemoryLimitBytes` when that is larger. Before, `quickjs.Compile` and `quickjs.New` compiled under the 32 MiB render limit, so the unminified dev bundle of a large app could fail with `compile bundle: quickjs: InternalError: out of memory`. Renders still run under `MemoryLimitBytes`.
