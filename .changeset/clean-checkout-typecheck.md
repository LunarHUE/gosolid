---
"@lunarhue/create-gosolid": patch
---

`typecheck` in a new app now passes on a clean checkout. It runs `gosolid gen` and `gosolid-vite types` before `tsc`, so you no longer need to build first, and the app's README explains the order.
