---
"@lunarhue/gosolid": minor
---

`cap()` takes a read adapter as its third argument: a function that turns the key's `DataRead` into the interface your app wants. Pages, layouts and `head` get its return type, so two GraphQL documents behind one capability each keep their own result type. The same adapter runs during server rendering, hydration and client navigation. Entries without one still read as `DataRead`. A late value no longer renders as `undefined` when a suspended server render starts over.
