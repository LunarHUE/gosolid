---
"@lunarhue/gosolid-vite": patch
---

`go.gen` takes `{ pkg, out }` to run the built-in `gosolid gen` on another package or into another file, so `gen: { pkg: "./webui" }` replaces a hand-written `go run ... gosolid gen --pkg ./webui` command and keeps the short `go ✓ gen` log line.
