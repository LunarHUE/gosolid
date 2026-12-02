---
"@lunarhue/solidgo": patch
---

Errors the router raises now start with a `solidgo[SGnnn]:` code (`SG5xx` for the router, `SG6xx` for the data stream), and `ERRORS.md` in the package explains each one. A `DataLoadError` keeps its `code`; its `message` now starts with the catalog code, such as `solidgo[SG601]: Machine not found`.

The package also ships an Agent Skill at `skills/solidgo/SKILL.md` that points coding agents at the types, generated files and error catalog.
