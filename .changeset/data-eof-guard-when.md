---
"@lunarhue/gosolid": patch
---

The `/_data` client no longer cancels a response body after its `done`, `redirect` or `status` frame. `readNDJSON` reads on to EOF in the background instead, so Chromium stops logging finished requests as `net::ERR_ABORTED`. A newer navigation, version skew or a bad frame still cancels the request. `guardLeave` takes an optional `{ when }` predicate: the browser asks before the tab closes only while some guard has no `when` or its `when()` returns true. In-app navigations run the guard either way.
