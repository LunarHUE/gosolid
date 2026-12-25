---
"@lunarhue/gosolid-vite": patch
---

Modules that import the same `*.client.tsx` component now share it. Once one route has preloaded or shown the component, another route renders it without its `fallback`.
