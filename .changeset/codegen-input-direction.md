---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` types loader inputs and middleware rules by how `encoding/json` decodes them. A type with `UnmarshalText` is a `string` and one with `UnmarshalJSON` is `unknown`, even without the matching `Marshal` method. A type with only `MarshalText` or `MarshalJSON` now takes its Go kind as input, which is what Go accepts. A struct whose input and output shapes differ gets an interface for each. The output keeps the plain name, and the input takes its package name as a prefix, or a number if another type has that name. A string type with `UnmarshalJSON` can still have a `gosolid:"enum=..."` tag. A map key in an input that is not a string or an integer needs `UnmarshalText`; `gosolid gen` reports one that only has `MarshalText`, which Go can't decode.
