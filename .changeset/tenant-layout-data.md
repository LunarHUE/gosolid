---
"@lunarhue/gosolid": patch
---

A layout's data loads again when a param in the layout's own folder changes, such as `[org]` for `orgs/[org]/layout.tsx`, even when no loader input names the param. A layout loader that reads the tenant from middleware no longer keeps the previous tenant's data.
