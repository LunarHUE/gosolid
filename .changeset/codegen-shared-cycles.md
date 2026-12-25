---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen` writes one interface for a Go type in a cycle, such as `Team` with a `[]Member` whose `Member` has a `*Team`, even if an app uses both types on their own. It used to add a numbered or prefixed copy. A type that contains itself through another type also keeps its input and output shapes apart.
