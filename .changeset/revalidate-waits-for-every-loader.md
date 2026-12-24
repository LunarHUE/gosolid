---
"@lunarhue/gosolid": patch
---

`revalidate()` no longer blanks the data of slower loaders when the first one answers. Each value stays on screen until its new one arrives, and the promise resolves once every loader has answered or the view has moved.
