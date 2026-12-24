---
"@lunarhue/gosolid": patch
---

Navigating to a route whose page chunk isn't loaded yet no longer runs the loaders of the layouts it shares with the current page again. Their data stays on screen.
