---
"@lunarhue/gosolid": minor
---

Add `clientOnly(() => import("./Widget"))` for components that need the browser. It takes the loaded component's props plus `fallback`, renders the fallback on the server and while the client hydrates, so the markup matches, then loads the module and mounts it. After hydration it loads at once, and `.preload()` starts the import early, say on hover.
