---
"@lunarhue/gosolid": patch
---

Render on the Go server without `URL` or `URLSearchParams`, which quickjs-ng doesn't have. `createMemoryHistory`, `href()`, `<Link>`, `useSearchParam` and a page's `search` now parse and write paths and query strings themselves, with the same output as `URLSearchParams`.
