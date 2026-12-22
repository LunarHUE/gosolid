---
"@lunarhue/gosolid": patch
---

`matchRoutes` and client navigation drop a trailing slash, so a link to `/machines/` shows the page at `/machines` instead of the not-found page. A catch-all's param loses the slash too: `/docs/a/` gives `a`, not `a/`. The Go module follows the same rule in `App.Match`, `Matcher.Match` and `/_data`, and answers a direct visit to `/machines/` with a 308 to `/machines`, query kept.
