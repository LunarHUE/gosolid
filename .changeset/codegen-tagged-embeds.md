---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` no longer leaves out an embedded unexported struct that has a `json` tag name, such as ``inner `json:"meta"` ``. `encoding/json` encodes it under that name.
