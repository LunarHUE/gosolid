---
"@lunarhue/gosolid-vite": patch
---

The dev server answers `/__open-in-editor` itself instead of sending it to Go, so a click on a file in Vite's error overlay opens the editor. That works for compile errors and for failed server renders, whose overlay now has absolute paths. Upgrade the Go module too: it draws the overlay of a failed render.
