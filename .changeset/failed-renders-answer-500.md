---
"@lunarhue/gosolid": patch
---

The server now returns 500 and logs the cause when an uncaught null or undefined rejection ends the render, when the initial shell exceeds `MaxOutputBytes`, or when a stack overflow escapes to the route error boundary before streaming starts.

An error handled by `error.tsx`, including a null rejection from QuickJS running out of memory, can still return 200 without a log. A stack overflow after a loader read inside `<Loading>` can leave that fragment empty until hydration. Once the shell goes out, the response status cannot change.
