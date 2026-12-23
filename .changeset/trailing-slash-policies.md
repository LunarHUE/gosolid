---
"@lunarhue/gosolid": minor
---

`href()`, `<Link>`, preloads and client navigation follow the trailing-slash policy Go sets with `gosolid.WithTrailingSlash`: `redirect` (the default, `/machines`), `always` (`/machines/`) or `preserve`. The page carries the policy, so there is no client setting. Under the default, client navigation to a path with an extra slash now shows the path without it, as a direct visit does.
