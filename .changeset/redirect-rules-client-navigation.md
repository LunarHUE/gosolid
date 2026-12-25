---
"@lunarhue/gosolid": patch
---

The bundled agent skill now says that `<Link>` and `navigate()` skip `WithRedirect` rules. Link to the new path, use a plain `<a>`, or return `gosolid.Redirect` from the old route's middleware or loader.
