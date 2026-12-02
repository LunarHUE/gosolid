---
"@lunarhue/gosolid-vite": patch
---

The dev server builds the Go binary with `-tags gosolid_dev`, which is now the only build that has the dev proxy. A new `go.tags` option adds more build tags, and any `-tags` in `GOFLAGS` are kept rather than replaced.
