---
"@lunarhue/gosolid": patch
---

Fix a 500 in 0.3.1 when a view beside the page, on a path Go's `ResolveViews` leaves out, reads its middleware context, as in `props.context.tenant.name`. The view now renders its `fallback` on the server and while the page hydrates, and mounts its route once `/_data` has sent that route's context. If the load fails, it shows the failure instead. The same goes for a view you mount after hydration, which could show the page's context for a moment. To render such a view in the server's HTML, return it from `ResolveViews`.

This holds for every such view, also when its route has no middleware, and when the app registers no `ResolveViews` at all, since Go then knows only the page. Give these views a `fallback`: without one they render nothing on the server. A view on the page's own path still renders with the page's context.

While it waits, or if the middleware ends the wait with a status such as 403, the view's `context()` is `{}`, not the page's. If the view is still waiting for its initial context after `onRedirect` handles sign-in, call `revalidate()` without a path to retry that initial load.

When you render `<RouterProvider>` by hand, put the page's context in `serverContexts` too. On the client, a `context` prop replaces the page's context, but not the one the server sent for another view.
