---
"@lunarhue/gosolid": patch
---

A server render that reads a missing browser, Node or Web Platform global, such as `window`, `process` or `fetch`, now logs its `GS820`, `GS821` or `GS822` code and hint. The dev error page shows them too. Only reads at import time used to get them. The fix is in the Go module, so upgrade that too.
