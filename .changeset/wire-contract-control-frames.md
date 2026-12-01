---
"@lunarhue/solidgo": minor
---

Finalize the `/_data` stream types. `DataStreamFrame` adds `RedirectFrame` and `StatusFrame`, which the server sends after `match` when middleware denies a request. A failed data frame's `error` now carries a required `code` of type `DataErrorCode` (`not_found`, `loader_failed`, `timeout`, `forbidden` or `bad_path`) and an optional safe `message`.
