---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` picks promoted fields the way `encoding/json` does. The shallowest field wins a name conflict, a tagged field beats an untagged one at the same depth, and a tie drops the name. Fields promoted through an embedded pointer are now optional, because a nil pointer leaves them out of the JSON.
