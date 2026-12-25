---
"@lunarhue/gosolid": patch
---

When middleware reads a query parameter that loaders omit, navigating to another value could leave the previous page's server-rendered data and context visible. The router now keeps those results with the query that produced them. Client data requests still send only the parameters loaders read.
