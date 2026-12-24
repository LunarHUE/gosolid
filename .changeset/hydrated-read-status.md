---
"@lunarhue/gosolid": patch
---

`status()` no longer stays `"pending"` on a cold load after the value has loaded. During a server render, `status()` now waits for its loader the way `data()` does, and so does `error()` of an `optional()` key. Outside `<Loading>` that wait holds the shell, so read them inside `<Loading>` when a loader is slow.
