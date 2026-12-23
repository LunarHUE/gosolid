---
"@lunarhue/gosolid-vite": patch
---

The dev console no longer freezes the browser when the Vite dev server restarts. It used to forward the `[vite]` error that Vite logs when a send fails on a closed socket, which caused another failed send, and so on without end. `console.error` calls that start with `[vite]` now stay in DevTools. Everything else still reaches the terminal.
