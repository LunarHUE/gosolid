---
"@lunarhue/gosolid": patch
---

After a shared layout's loader fails, a route under the same layout loads it again. It no longer shows the value from before the failure as a success, whether the failed page is still on screen, was left, or the route was cached.
