---
"@lunarhue/gosolid": patch
---

`RequestEvent` and the request log now describe failed and redirected requests correctly.

- When a required loader's error makes an SSR page a 5xx, `Err` wraps that error.
- When a handler panics before it sends a response, the event has status 500 and an `Err` with the panic's value. The panic still reaches `net/http` unchanged. This includes `http.ErrAbortHandler`, which `errors.Is` finds in `Err`.
- When a loader redirects a page render, `Redirect` holds the target, the loader has no `ErrCode`, and QuickJS no longer logs an error.
- `Path` leaves out the query on `/_data` requests, as it does on every other kind. The `/_data` error logs leave it out too.

`gosolidtest.Recorder.SSR` now finds the recorded error when a path is percent-encoded. Before, it could pass a page whose render failed after the shell.
