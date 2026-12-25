---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` follows `encoding/json` when `MarshalText` has a pointer receiver. A loader that returns the value itself, or a map of values, sends the underlying struct, so its type is now that struct instead of `string`. If an app sends a Go struct both ways, it gets two interfaces, and the second takes its package name as a prefix, such as `Price` and `ModelsPrice`.

If a field uses a string enum but Go encodes it as a number because its pointer-receiver `MarshalText` cannot run, generation now reports an error. Return a pointer to the containing struct to make the field addressable, or remove the string enum if the number is intended.
