---
"@lunarhue/solidgo-vite": minor
---

Build the client and the server. When `src/entry-server.tsx` exists, `vite build` writes `dist/client/` for the browser, `dist/ssr.js` as one self-contained ES2023 IIFE for quickjs-ng, and `dist/routes.json` with each route's `meta` and `data`. An import of a Node built-in in the server bundle fails the build. The dev server serves `/__solidgo/routes.json` and `/__solidgo/ssr.js` with a revision in `X-SolidGo-SSR-Rev` and `ETag`, answers 304 to `If-None-Match`, and turns `POST /__solidgo/server-ready` into a `solidgo:server-restarted` HMR event. New options: `outDir`, `ssrEntry`, `clientEntry`, and `codegen`, which runs `solidgo gen` (or your command) when Go files change.
