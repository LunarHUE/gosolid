---
"@lunarhue/gosolid": minor
"@lunarhue/gosolid-vite": minor
---

A failed loader now shows `not-found.tsx` with a 404 or the nearest `error.tsx` with a 500, on cold loads and on navigation. Wrap a key in the new `optional()` to keep its failure on `props.data.<key>.error()` as before.
