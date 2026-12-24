---
"@lunarhue/gosolid-vite": patch
---

Serve modules outside `src/` in dev. Files such as `lib/helper.ts` and `data/items.json`, and every route of a `create-gosolid --no-src` app, got Go's 404 page under `vite` and never hydrated. Opening Go's port directly also needs the matching Go module version.
