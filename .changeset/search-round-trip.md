---
"@lunarhue/gosolid": patch
---

Search params now read back what links, `navigate()` and `useSearchParam` setters write.

- A `Date` is written as its ISO string instead of quoted JSON, and so is any other object whose JSON is a string, such as a `URL`. An invalid `Date` is left out.
- `{ ...prev, page: 2 }` keeps a transformed value's original text, so `?from=2026-01-15` stays as it is.
- `?tag=red` now works with an array schema such as `v.optional(v.array(v.string()), [])`, on direct loads too. The router tries the plain string first, so schemas that accept a string read the same as before.
