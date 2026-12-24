---
"@lunarhue/gosolid": patch
---

Three kinds of failed server render now answer 500 and log the cause instead of sending a 200.

- A render that throws `null` or `undefined` sent an empty page. QuickJS throws `null` when it runs out of memory.
- A shell over `MaxOutputBytes` sent only `<!DOCTYPE html>`.
- A stack overflow under `error.tsx` rendered `error.tsx` in production builds. Your own `<Errored>` still handles one inside it.
