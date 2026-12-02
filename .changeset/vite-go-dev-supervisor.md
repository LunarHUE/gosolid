---
"@lunarhue/gosolid-vite": minor
---

Add the `go` option, which makes `vite` the whole dev loop. The dev server runs `gosolid gen`, builds the Go package, starts it with `GOSOLID_DEV` set to Vite's bound address, rebuilds and restarts it when a `.go` file changes, keeps the old server when a build fails, and stops it when Vite exits. App requests are proxied to `go.addr`. `go.external` or `GOSOLID_GO_SERVER` points the proxy at a Go server you run yourself instead.

This replaces `gosolid dev`, `gosolid build` and `gosolid.yaml`, and the `goServer` and `codegen` options: use `go: { external }` for `goServer`, and `go.gen` and `go.watch` for `codegen`. `installCodegen` and `CodegenOptions` are gone.
