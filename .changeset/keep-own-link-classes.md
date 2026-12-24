---
"@lunarhue/gosolid": patch
---

On a page served through Go's `WithRewrite`, `<Link>` keeps the names in its own array or object `class` when they also appear in `activeClass` or `inactiveClass`. Hydration used to remove them when the link's active state changed.
