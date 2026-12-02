---
"@lunarhue/gosolid-vite": patch
---

Faster dev and build loops on large apps. The dev server keeps its SSR revision when you edit a `.go` file, `go.mod`, `go.sum`, a `*.client.ts(x)` module or a plain stylesheet, so Go no longer waits on a fresh `ssr.js` for changes that can't affect it. A stylesheet the server bundle imports with `?inline` or `?raw`, and CSS modules, still make a new revision. With `go` set, the dev server builds `ssr.js` alongside each new `routes.json` and warms both once it starts listening. The dev Go binary links with `-ldflags=-s -w`, which roughly halves link time.

`vite build` imports route modules for `routes.json` in parallel and writes route types once per build instead of once per environment plus the internal manifest server. On a 107-route app the `routes.json` step went from 2.4–3.5 s to 1.4–1.6 s.
