---
"@lunarhue/gosolid": patch
---

`RequestEvent` and the request log now describe failed and redirected requests correctly.

- When a required loader's error makes an SSR page a 5xx, `Err` wraps that error.
- When a handler panics, `Err` holds the panic's value, and the status is 500 if the handler had written nothing. The panic still reaches `net/http` unchanged. This includes `http.ErrAbortHandler`, which `errors.Is` finds in `Err`. When a client leaves in the middle of a stream, such an abort sets only `Aborted`.
- When a loader redirects a page render, `Redirect` holds the target, the loader has no `ErrCode`, and QuickJS no longer logs an error. An engine or worker failure in the same render is still logged and set as `Err`.
- `Path` leaves out the query on `/_data` requests, as it does on every other kind. The `/_data` error logs leave it out too.

`gosolidtest.Recorder.SSR` now finds the recorded error when a path is percent-encoded. Before, it could pass a page whose render failed after the shell.
