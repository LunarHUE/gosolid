---
"@lunarhue/gosolid": patch
---

On a cold load, a view beside the page, such as a drawer in a query param, now gets its own route's middleware context as `props.context`, in the server's HTML and after hydration. It used to get the page's, or none, which could show another tenant's values or answer 500. If you render `<RouterProvider>` on the server by hand, pass those contexts in the new `serverContexts` prop.
