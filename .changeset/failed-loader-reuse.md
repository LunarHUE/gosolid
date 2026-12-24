---
"@lunarhue/gosolid": patch
---

A failed loader's result is no longer reused for the cache's `ttl`. Coming back to a page whose loader failed, or clicking a link whose preload failed, asks Go again. Pages and preloads that loaded are still reused.

The optional `onFail(key)` callback on `DataClientOptions` runs when a data frame reports a loader failure.
