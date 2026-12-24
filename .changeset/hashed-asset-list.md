---
"@lunarhue/gosolid-vite": patch
---

Stop browsers from keeping files without a hash in their name for a year. Go used to serve everything under `/_client/assets/` as immutable, so a changed `public/assets/logo.svg`, or a file your own `entryFileNames` or `assetFileNames` name without `[hash]`, stayed stale after a deploy. `vite build` now lists the files it named by their hash in `dist/client/.vite/gosolid-assets.json`, and Go revalidates the rest. Upgrade the Go module along with the npm packages: the new Go module revalidates every asset of a build without that list.
