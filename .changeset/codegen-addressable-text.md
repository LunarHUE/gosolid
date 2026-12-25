---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` follows `encoding/json` when `MarshalText` has a pointer receiver. A loader that returns the value itself, or a map of values, sends the underlying struct, so its type is now that struct instead of `string`. If an app sends a Go struct both ways, it gets two interfaces, and the second takes its package name as a prefix, such as `Price` and `ModelsPrice`.
