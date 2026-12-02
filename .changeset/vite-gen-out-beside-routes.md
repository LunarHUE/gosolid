---
"@lunarhue/gosolid-vite": patch
---

The dev server's `gosolid gen` now writes `capabilities.gen.ts` into the folder that holds `routesDir`, beside `app.tsx`. With `routesDir: "routes"` that is the app root instead of a `src/` folder the app doesn't have.
