---
"@lunarhue/gosolid": patch
---

A required loader that fails after the shell no longer replaces its `<Loading>` fallback with content rendered from `undefined`. The fallback stays until the page hydrates and shows `error.tsx` or the not-found page. A read with `optional()` that fails after the shell now has its `error()`, and an `"error"` status, in the server's HTML.
