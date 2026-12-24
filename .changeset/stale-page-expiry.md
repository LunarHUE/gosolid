---
"@lunarhue/gosolid": patch
---

A page's cached data now expires `ttl` (10 seconds by default) after the page leaves the screen in two cases where it never did. One is a page whose query changed or whose query-view drawer opened and closed. The other is a page behind a middleware status such as 403, where Back kept showing the old page even after its access was revoked. Layouts still on screen beside the status keep their data.
