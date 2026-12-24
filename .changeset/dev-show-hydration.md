---
"@lunarhue/gosolid-vite": patch
---

Compile the dev server's `ssr.js` in the same Solid mode as the browser's modules, so content inside `<Show>` hydrates under `vite` instead of staying dead with a "Hydration key miss" warning. Production builds don't change.
