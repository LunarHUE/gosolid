---
"@lunarhue/gosolid": patch
---

When middleware stops a navigation that changes a param in a layout's own folder, that layout leaves the screen instead of showing the previous tenant's data under the new param. The layouts that stay keep the params, data and context of the route before, `useParams()` included, and pass their capability hooks the inputs their data was loaded with. The `status` component's `useParams()` reads the new path's params.
