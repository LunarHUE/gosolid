---
"@lunarhue/gosolid-cli": patch
---

On macOS and Linux, a `SIGINT`, `SIGTERM` or `SIGHUP` sent only to the npm wrapper now stops the `gosolid` binary it runs. `gosolid gen --watch` used to keep running after a script or supervisor stopped the wrapper's PID. The wrapper now also waits for the binary and exits with its code, so Ctrl-C on `gosolid gen --watch` exits 0 instead of ending the wrapper with `SIGINT`.
