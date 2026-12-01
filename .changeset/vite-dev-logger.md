---
"@lunarhue/solidgo-vite": minor
---

Print the Go server's log in one format. JSON request records from Go become lines like `GET /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)`, `go gen`, `go build` and `ssr ready` print as `✓` steps with their time, and anything else Go writes, such as a panic, prints as it is. The new `log` option sets the timing detail (`render`, `summary`, `detailed` or `off`, overridden by `SOLIDGO_LOG_TIMINGS`) and whether asset requests show. The plugin's logger also drops Vite's `(ssr) connected.` message, and the ssr build no longer warns `MISSING_NAME_OPTION_FOR_IIFE_EXPORT` when the server entry has exports.

`formatGoLog` is replaced by `formatGoLine`, which takes the log options and no longer prefixes lines with `[go]`.
