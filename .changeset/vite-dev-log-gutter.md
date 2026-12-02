---
"@lunarhue/gosolid-vite": patch
---

Dev log failures read better. A `✗` line is red all through, and the output of a failed `go build`, `gosolid gen` or custom `go.gen` command sits under it in a `│` gutter instead of starting at column 0, with `file:line:col` left whole. Plain lines the Go server prints outside `slog`, such as `bind: address already in use` or a panic, get the `go` badge and a gutter, red and logged as errors when they come on stderr.
