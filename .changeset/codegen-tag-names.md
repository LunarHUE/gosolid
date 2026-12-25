---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` ignores `json` tag names that `encoding/json` rejects, such as `json:"it's"`, and uses the Go field name instead. The tag's options still apply.
