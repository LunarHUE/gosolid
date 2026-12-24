---
"@lunarhue/gosolid": patch
---

Coming back to a cached route no longer puts an older value back into a shared layout. The route takes over the layout data loaded since, from `retry()` or from a sibling route, without a request. A route whose chunks were still loading when its data was requested now shares its layout data with its siblings too.
