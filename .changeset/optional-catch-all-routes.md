---
"@lunarhue/gosolid": patch
"@lunarhue/gosolid-vite": patch
---

Support optional catch-all routes. A `[[...slug]]` folder serves the path above it and every path below it from one page: `docs/[[...slug]]/page.tsx` matches `/docs` with `params.slug` set to `""` and `/docs/a/b` with `"a/b"`. routes.json marks the route with `"optionalSplat": true`, the Go matcher registers both patterns, and `href()` leaves the segment out when the param is missing or empty. The client router no longer matches `/docs` against a required `[...slug]` route, which Go never did.
