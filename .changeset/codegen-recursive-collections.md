---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` no longer crashes on a map, slice or array type that contains itself, such as `type Dir map[string]Dir`. It writes a recursive type alias named after the Go type.
