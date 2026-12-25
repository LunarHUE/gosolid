---
"@lunarhue/gosolid-intl": patch
---

`Intl.DateTimeFormat`'s `formatRange()` and `formatRangeToParts()` show both years when a range of a month and day crosses a year boundary, as browsers do. "Jul 1, 2026 – Feb 3, 2027" used to render as "Jul 1 – Feb 3" on the server.

Upgrade the Go module too. QuickJS now fills in the default date and time fields for `Date.toLocaleString()` and its date-only and time-only variants. Invalid dates return `"Invalid Date"`. Typed arrays pass the locale and formatting options to each element.
