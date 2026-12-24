---
"@lunarhue/gosolid": patch
---

On a cold load, a view beside the page, such as a drawer in a query param, now gets its own route's middleware context as `props.context`, in the server's HTML and after hydration. It used to get the page's, or none, which could show another tenant's values or answer 500. A view that Go's `ResolveViews` leaves out gets an empty context until `/_data` sends its own.

A drawer whose path has spaces or non-ASCII characters, such as `/orgs/café`, now finds the route, context and data Go sent for it, however the URL escapes them.

If you render `<RouterProvider>` on the server by hand, pass the views' contexts in the new `serverContexts` prop.
