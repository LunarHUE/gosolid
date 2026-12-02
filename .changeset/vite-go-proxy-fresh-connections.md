---
"@lunarhue/gosolid-vite": patch
---

The dev proxy to the Go server opens a new connection per request and gives up on a request after 30 seconds. Reusing a kept-alive socket to a server that had just restarted could fail the next request, more often through a forwarded port such as VS Code's over SSH.
