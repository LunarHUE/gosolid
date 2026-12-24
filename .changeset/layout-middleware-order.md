---
"@lunarhue/gosolid-vite": patch
---

`routes.json` now lists the `meta` keys of one layout or page alphabetically, after those of the layouts around it. With the matching Go release, layout middlewares run from the root layout to the page whatever their names are. The file's format is unchanged, so older Go servers still read it.
