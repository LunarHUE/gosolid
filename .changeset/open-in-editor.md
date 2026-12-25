---
"@lunarhue/gosolid-vite": patch
---

The dev server answers `/__open-in-editor` itself instead of sending it to Go, so a click on a file in Vite's compile error overlay opens the editor. Upgrade the Go module too if you open the app on Go's port.
