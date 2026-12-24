---
"@lunarhue/gosolid-vite": patch
---

Pre-bundle the GoSolid runtime and what the routes import when `vite` starts with a cold cache, so the first visit no longer reloads the page or crashes hydration with two copies of Solid. Your own `optimizeDeps` settings still apply.
