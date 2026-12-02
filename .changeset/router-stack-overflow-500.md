---
"@lunarhue/gosolid": patch
---

A stack overflow during a server render now fails the render, so Go answers 500, instead of rendering the nearest `error.tsx` with a 200. The default QuickJS stack limit in the Go module rises from 512 KiB to 2 MiB, enough for routes nested 64 layouts deep.
