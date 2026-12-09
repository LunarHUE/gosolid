---
"@lunarhue/gosolid-vite": minor
"@lunarhue/gosolid-cli": minor
---

The `go` option now records the running Go server in `.gosolid/tmp/server.pid`, and on start stops a server an earlier `vite` left behind (after `SIGKILL`, a closed terminal or a cancelled task), so the next run no longer fails with `bind: address already in use`. It checks that the recorded PID still runs `.gosolid/tmp/server` before it signals anything, so a PID the system gave to another program is left alone. The new `gosolid stop` command does the same from the command line: SIGTERM to the server's process group, SIGKILL after `--timeout` (5s). Both are Unix only.
