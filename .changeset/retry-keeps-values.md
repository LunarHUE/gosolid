---
"@lunarhue/gosolid": patch
---

A read's `retry()` no longer blanks the other reads on the route. Page and layout data that has loaded stays on screen until its new value arrives, and stays if the retry's request fails. A Go restart in dev keeps it on screen the same way while the data loads again.
