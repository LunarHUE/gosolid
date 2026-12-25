---
"@lunarhue/gosolid-cli": patch
---

When a Go type needs separate input and output interfaces, `gosolid gen` reserves existing names before naming the new shapes. For example, if two packages already export `Filter` and `ModelsFilter`, a new input shape gets `Filter2`.

Check imports if you use recursive generic types. If 0.3.3 combined distinct instances into one interface, the generator can now emit two. The original name may refer to a different instance than before. Adding a new generic instance can still change names.

A `gosolid:"enum=..."` tag still works on a type with `MarshalText` and its own `UnmarshalJSON`, and on a pointer to a type with `MarshalText`. The pointer type now includes `null`.
