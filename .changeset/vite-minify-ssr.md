---
"@lunarhue/gosolid-vite": patch
---

`vite build` now minifies `dist/ssr.js`. Vite leaves server builds unminified, so the plugin sets `minify: "oxc"` on the `ssr` environment unless the app sets `build.minify` or `environments.ssr.build.minify` itself. The dev server's `/__gosolid/ssr.js` stays unminified. On `examples/basic`, ssr.js drops from 479 KB to 198 KB (124 KB to 67 KB gzipped).
