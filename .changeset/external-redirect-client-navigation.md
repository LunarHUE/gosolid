---
"@lunarhue/gosolid": patch
---

The README, `ERRORS.md` and the bundled agent skill now say that `gosolid.ExternalRedirect` works only when the browser loads the page from the server. After a `<Link>` or `navigate()`, middleware that returns it gives status 500 (GS817) and a loader fails with `loader_failed`. Link to such a route with a plain `<a>`.
