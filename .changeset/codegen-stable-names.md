---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` keeps the interface names of 0.3.3 for types that share a name, such as instances of a generic type or `Filter` in two packages. An input or output shape that 0.3.3 didn't have gets a new name and never takes one from another type. A `gosolid:"enum=..."` tag also still works on a type with `MarshalText` and its own `UnmarshalJSON`, and on a pointer to a type with `MarshalText`, which now includes `null`.
