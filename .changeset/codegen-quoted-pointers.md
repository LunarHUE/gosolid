---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` types a pointer to a scalar tagged `json:",string"` as `string | null`, and `json.Number` as `number`, to match the JSON `encoding/json` writes.
