---
"@lunarhue/gosolid": patch
---

Keep a capability's `subscribe` running through `revalidate()` and search changes its input doesn't read, instead of reconnecting each time. `hydrate` now gets each value the server sent once, so a search change, a second view or a return to the page no longer puts an old value back over newer edits in your client cache.
