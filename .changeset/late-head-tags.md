---
"@lunarhue/gosolid": patch
---

A `head` that reads a loader the page only reads inside `<Loading>` no longer empties the server's `<head>`. Static tags, layout titles and `??` fallbacks are in the HTML, and the browser sets the loaded values. While the value loads, the server runs `head` with its `data()` as `undefined`.
