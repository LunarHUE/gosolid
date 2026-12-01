---
"@lunarhue/solidgo": patch
---

Wait for the server's middleware before rendering a route on an SPA navigation. The view used to render the new route as soon as its chunks loaded and only then follow a `redirect` frame or report a `status` frame, so a guarded page could render for a moment without its middleware context. It now renders once the first data frame arrives or the load ends; after a redirect or status it keeps the page it was on.
