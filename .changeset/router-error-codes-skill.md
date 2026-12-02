---
"@lunarhue/gosolid": patch
---

Errors the router raises now start with a `gosolid[GSnnn]:` code (`GS5xx` for the router, `GS6xx` for the data stream), and `ERRORS.md` in the package explains each one. A `DataLoadError` keeps its `code`; its `message` now starts with the catalog code, such as `gosolid[GS601]: Machine not found`.

The package also ships an Agent Skill at `skills/gosolid/SKILL.md` that points coding agents at the types, generated files and error catalog.
