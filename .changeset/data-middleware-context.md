---
"@lunarhue/gosolid": minor
---

Stream middleware context over `/_data`. After the route's middleware lets a request through, the server sends a `context` frame right after `match` and before any data. On an SPA navigation each `<RouterView>` now hands its layouts and page the context of the path it shows, instead of keeping the one the cold load rendered with. `ViewHandle.context`, `DataClient.context()`, `DataCacheEntry.context()` and the `onContext` option expose it, and a finished load's result carries it.
