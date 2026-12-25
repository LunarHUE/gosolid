---
"@lunarhue/gosolid-vite": patch
---

The dev server now rebuilds after an edit to a Go package the server imports from a folder named `dist`, or from inside one. It used to serve stale output until another package changed. Build output embedded from `dist` still doesn't trigger a rebuild.
