---
"@lunarhue/gosolid-vite": patch
---

Images, `public/` files and `base: "/_client/"` now work in `vite` dev as they do in production.

- An imported image has the same URL in server-rendered HTML as in the browser. It used to be a hashed `/assets/` URL that nothing served, so the image stayed broken after hydration.
- Files in `public/` load on Vite's port and on Go's, directly and through `WithRewrite`. Go's redirects, proxies, handlers and routes without params still come first.
- With `base: "/_client/"`, pages load their scripts and stylesheets under it instead of getting 404s.

Upgrade the Go module along with the npm packages: `public/` files need both.
