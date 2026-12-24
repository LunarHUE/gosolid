---
"@lunarhue/gosolid": patch
---

`revalidate()` during a navigation loads the new page's data again, so the page no longer shows data from before the save. Going back loads the previous page afresh too. Layout data both pages share stays on screen until its new value arrives.
