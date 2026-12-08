---
"@lunarhue/gosolid": patch
---

A route can opt out of the `titleTemplate` above it with `titleTemplate: null`, so `{ title: "Sign in", titleTemplate: null }` renders "Sign in", and the routes inside it are opted out too. A function template now gets `undefined` when no route inside it sets a title, so ``(title) => (title === undefined ? "Acme" : `${title} · Acme`)`` gives untitled pages a default. Its type is now `(title?: string) => string`, so a template typed `(title: string) => string` has to handle the missing title. `<RouterProvider>`, `createServerEntry` and `hydrateApp` take a `head` option for the app's own head, which the routes' heads merge into as a nested layout's would. The server's `<title>` and the client's `document.title` come from the same merge.
