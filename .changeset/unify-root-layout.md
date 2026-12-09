---
"@lunarhue/gosolid": minor
"@lunarhue/gosolid-vite": minor
"@lunarhue/create-gosolid": minor
---

The root `src/routes/layout.tsx` is now the whole app shell, and `src/root.tsx` and `src/app.tsx` are gone.

- The root layout's default export renders once, above the page and above any `<RouterView>` it holds, and stays mounted when the page or a secondary view navigates. A `<RouterView>` inside another view skips the root layout and leaves the head alone unless it gets `head`.
- `export function Document(props: DocumentProps)` in the root layout renders `<html>`, `<head>` and `<body>` around `props.children`, which holds `<div id="app">` and the entry's scripts. It runs on the server only, outside hydration, and the Vite plugin strips it, and the imports only it uses, from the browser build. Without it the server renders a default document. The browser hydrates `#app`.
- `unsafeHydrateDocument: true` on the Vite plugin, `createServerEntry` and `hydrateApp` hydrates the whole `document` instead. The root layout's default export then renders `<html>` with `<Head />` and `<Scripts />`, which `@lunarhue/gosolid/router` now exports along with `DocumentProps`. Without a root layout the plugin fails with GS414.
- `createServerEntry` takes `layout` (the root layout's exports) in place of `root` and `app`, and `hydrateApp` no longer takes `app`. `<Outlet />` is removed.
- A `<RouterView>` keeps each layout and the page mounted while the route it renders stays, so a navigation that only changes the query, or moves between pages under one layout, no longer mounts those layouts again.
- create-gosolid templates no longer write `src/app.tsx`; `--tailwind` imports `app.css` from the root layout.

To migrate a 0.1 app:

1. Move what `src/app.tsx` rendered around `<RouterView />` into the root layout's default export, around `{props.children}`: providers, CSS imports and secondary `<RouterView>`s. A `status` or `fallback` on the page view becomes a layout that reads `useViewStatus()`.
2. Move `src/root.tsx` into `export function Document(props: DocumentProps)` in the root layout, with `{props.children}` in place of `<Outlet />` and `<Scripts />`.
3. Delete both files. While either exists, the generated entries fail with GS413.
4. A custom `src/entry-server.tsx` passes `layout` from `import * as layout from "./routes/layout.tsx"`. A custom `src/entry-client.tsx` drops `app` and renders `<RouterView />` inside its provider.
