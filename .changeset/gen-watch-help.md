---
"@lunarhue/gosolid-cli": patch
---

`gosolid gen -h` now says which files `--watch` leaves out: `*_test.go` and anything in a folder named `.git`, `node_modules`, `.gosolid` or `dist`.
