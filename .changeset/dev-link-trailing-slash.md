---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

Under the Vite dev server, server-rendered `href()` and `<Link>` URLs follow the trailing-slash policy for every route of the app. Before, only links to the page being rendered did.
