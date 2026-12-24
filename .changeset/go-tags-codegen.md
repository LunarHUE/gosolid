---
"@lunarhue/gosolid-vite": patch
---

`go.tags` now reaches the `gosolid gen` the dev server runs, so `capabilities.gen.d.ts` includes capabilities registered in files behind those build tags. A custom `go.gen` shell command still sets its own tags.

The dev server also keeps `-tags` saved with `go env -w` when it builds the Go server, and reads quoted `GOFLAGS` such as `'-tags=a b' '-ldflags=-s -w'` as Go does.
