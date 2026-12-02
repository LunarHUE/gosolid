---
"@lunarhue/gosolid": minor
---

Stream route data from the server. `cache.stream(path, { key: promise })` takes the promises of the loaders a server render started. A page's `data()` read on the server then waits for its key: outside `<Loading>` it holds the shell, and inside a `<Loading>` boundary the fallback goes out with the shell and the fragment follows when the key lands. Each `<RouterView>` sends the path's data to the client as a promise that settles with the last key, so a page whose loaders finish after the shell still hydrates without a `/_data` request. `DataCacheEntry` gains `streaming`, the keys still on their way.
