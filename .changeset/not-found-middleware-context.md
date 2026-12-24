---
"@lunarhue/gosolid": patch
---

`not-found.tsx` now gets the values of its own middleware as `props.context` when a required loader returns `gosolid.ErrNotFound`, as its generated types say. They used to be missing, so reading one crashed the page: a cold load answered in plain text and a client navigation stopped the app. If one of those middlewares redirects or answers with a status, that now happens instead of the 404 page, as it already does at a path no route matches. Upgrade the Go module along with the npm packages to get the fix.
