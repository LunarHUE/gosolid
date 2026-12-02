---
"@lunarhue/gosolid": patch
---

`gosolid.New` no longer posts `/__gosolid/server-ready` in the background. It fired before the server was listening, and apps that also called `app.NotifyDevServerReady` signalled Vite twice per start. Call `app.NotifyDevServerReady(ctx)` once the listener is bound, as the examples and `create-gosolid` templates already do.
