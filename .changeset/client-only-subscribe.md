---
"@lunarhue/gosolid": patch
---

A capability's `subscribe` hook no longer runs during server rendering. A cold load renders the Go loader's value, and a hook that reads `window` no longer answers 500. The page hydrates with the server's value, then moves to the subscription once hydration settles and its `status()` is no longer `pending`.
