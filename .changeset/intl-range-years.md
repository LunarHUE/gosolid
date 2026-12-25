---
"@lunarhue/gosolid-intl": patch
---

`Intl.DateTimeFormat`'s `formatRange()` and `formatRangeToParts()` show both years when a range of a month and day crosses a year boundary, as browsers do. "Jul 1, 2026 – Feb 3, 2027" used to render as "Jul 1 – Feb 3" on the server.
