---
"@lunarhue/gosolid": patch
---

When a second `revalidate()` overtakes the first, the first promise resolves with the second one's data instead of right away.
