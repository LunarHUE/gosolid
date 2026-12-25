---
"@lunarhue/gosolid": patch
---

A loader input, capability input or middleware rule that makes the JSON decoder panic now fails with `gosolid.ErrBadInput`. `encoding/json` panics when it fills a tagged embedded pointer to an unexported struct, and a custom `UnmarshalJSON` can panic too. The error leaves out the panic's value. Panics in your own loaders and middlewares are unchanged.
