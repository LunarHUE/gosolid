---
"@lunarhue/gosolid": patch
---

A `head` that reads a loader the page only reads inside `<Loading>` no longer empties the server's `<head>`. The first HTML now waits for the loaders `head` reads and has every tag with its loaded value. Other loaders stream as before. To send the first HTML sooner, leave slow data out of `head`.
