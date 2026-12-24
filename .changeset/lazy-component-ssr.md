---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

Render Solid `lazy()` components on the server, in production builds and under `vite`. A cold load of a route that used one answered 500. The page now links the component's chunk and stylesheets, and the browser loads the chunk before it hydrates. Upgrade both packages together.
