---
"@lunarhue/gosolid": patch
---

A navigation now follows a loader's redirect that arrives after another loader's data while the route's chunks are still loading. Before, the redirect was dropped and the page showed at the old URL.
