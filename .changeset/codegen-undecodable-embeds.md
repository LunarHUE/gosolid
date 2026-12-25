---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` types input and rule fields that Go can't decode as `never`. They are the fields of an embedded pointer to an unexported struct, such as ``*inner`` or ``*inner `json:"meta"` ``, where `encoding/json` fails or panics on any value, `null` included. Export the struct or embed it by value to accept the field.
