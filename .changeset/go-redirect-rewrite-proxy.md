---
"@lunarhue/gosolid": minor
---

The Go module adds `gosolid.WithRedirect`, `gosolid.WithRewrite` and `gosolid.WithProxy`, so redirects, internal rewrites and `/api` proxying live in the Go binary for dev and production alike. Patterns use route syntax (`/old-blog/{slug}`, `/legacy/{path...}`). On each request Go checks the path first, then runs redirects, then proxies, then rewrites, and the first match in each list wins. Every redirect target built from request values is re-checked, so a wildcard can't turn into `//evil.com`. `ERRORS.md` documents the new startup errors GS823, GS824 and GS825.
