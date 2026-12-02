---
"@lunarhue/gosolid-vite": minor
---

Build the client and the server. When `src/entry-server.tsx` exists, `vite build` writes `dist/client/` for the browser, `dist/ssr.js` as one self-contained ES2023 IIFE for quickjs-ng, and `dist/routes.json` with each route's `meta` and `data`. An import of a Node built-in in the server bundle fails the build. The dev server serves `/__gosolid/routes.json` and `/__gosolid/ssr.js` with a revision in `X-GoSolid-SSR-Rev` and `ETag`, answers 304 to `If-None-Match`, and turns `POST /__gosolid/server-ready` into a `gosolid:server-restarted` HMR event. New options: `outDir`, `ssrEntry`, `clientEntry`, and `codegen`, which runs `gosolid gen` (or your command) when Go files change.
