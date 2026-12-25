---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` no longer crashes on a struct that embeds itself, directly or through another struct. It writes the fields `encoding/json` encodes.
