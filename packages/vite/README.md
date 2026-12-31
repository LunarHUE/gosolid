# @lunarhue/gosolid-vite

The Vite 8 plugin for GoSolid apps.

GoSolid is pre-1.0, and a minor release can still break the API. On `buildStart` the plugin scans the routes folder, fails the build if two routes conflict, and writes route types to `.gosolid/`. The dev server rewrites them when you add or remove a route file or folder. It generates the route table and both entries, so an app is its routes folder and nothing else: `vite build` writes the browser build, the QuickJS server bundle and `routes.json`, and the dev server serves the last two live to Go.

```sh
bun add -D @lunarhue/gosolid-vite vite
```

```ts
// vite.config.ts
import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [gosolid(), solid({ ssr: true })],
});
```

| Option         | Default                | What it sets                                     |
| -------------- | ---------------------- | ------------------------------------------------ |
| `routesDir`    | `src/routes`           | The folder of file routes, relative to the root. |
| `generatedDir` | `.gosolid`             | Where generated route types go.                  |
| `outDir`       | `dist`                 | The build output folder.                         |
| `ssrEntry`     | `src/entry-server.tsx` | The server entry, bundled into `ssr.js`. A generated one when the file doesn't exist. |
| `clientEntry`  | `src/entry-client.tsx` | The browser entry. A generated one when the file doesn't exist. |
| `clientBoundaries` | `true`             | Turns default imports of `*.client.tsx` components into `clientOnly()` components. See [Client components](#client-components). |
| `intl`         | off                    | Opt-in ECMA-402 `Intl` polyfills for QuickJS SSR (requires `@lunarhue/gosolid-intl`). Does not include `Intl.Collator`, so [sort strings in a Go loader](https://github.com/LunarHUE/gosolid/blob/main/packages/intl/README.md#sorting-strings) instead of with `localeCompare()`. `defaultTimeZone` applies during SSR only, and the default `timeZones: "golden"` leaves out some zones. See [Time zones](https://github.com/LunarHUE/gosolid/blob/main/packages/intl/README.md#time-zones). |
| `ssrGlobals`   | `"warn"`               | Static SSR browser-global check (`GS104`): `"warn"`, `"error"`, or `"off"`. |
| `go`           | off                    | Builds, runs and proxies to the Go server in dev. See below. |

## File routes

| File or folder   | What it does                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `page.tsx`       | The page for the folder's path. `src/routes/page.tsx` is `/`.               |
| `page.client.tsx`| A page only the browser renders. See below. A folder has `page.tsx` or `page.client.tsx`, not both. |
| `layout.tsx`     | Wraps every page in its folder and below.                                    |
| `error.tsx`      | The error view for its folder and below, shown when a required loader fails or a component throws. It renders inside the folder's layout. |
| `not-found.tsx`  | The page for paths no route matches, and for a required loader that finds nothing. Top level or a top-level group only. |
| `(name)/`        | A route group. It scopes layouts and `meta` and adds nothing to the URL.     |
| `[id]/`          | A param. It becomes `{id}` in the Go pattern.                                |
| `[...path]/`     | A splat that takes the rest of the path. It must be the last segment.        |
| `[[...path]]/`   | An optional catch-all: a splat that also matches the folder above it. It must be the last segment. |

`docs/[...slug]/page.tsx` matches `/docs/` and `/docs/a/b`, but not `/docs`. `docs/[[...slug]]/page.tsx` matches all three with one page and one loader, with `params.slug` set to `""` on `/docs` and `"a/b"` on `/docs/a/b`. At the top, `[[...slug]]/page.tsx` matches `/` and every other path a more specific route doesn't take. `href("/docs/[[...slug]]")` gives `/docs`, and `href("/docs/[[...slug]]", { params: { slug: "a/b" } })` gives `/docs/a/b`. routes.json writes the route as `/docs/{slug...}` with `"optionalSplat": true`, and the Go server registers both `/docs` and `/docs/{slug...}` for it.

Two routes that Go's `net/http` would call conflicting fail the scan, such as `(a)/foo/page.tsx` beside `(b)/foo/page.tsx`, `machines/[id]` beside `machines/[slug]`, or `docs/page.tsx` beside `docs/[[...slug]]/page.tsx`.

A `page.client.tsx` page never runs on the server. `ssr.js` renders its layouts around an empty page, and the browser hydrates that and then mounts the page from its own chunk. routes.json takes the route's `meta` from its layouts alone, so a page under `(authed)/layout.tsx` is still behind Go's auth middleware, and Go loads no `data` for it; its `PageProps` say so. Use it for pages that are all browser, such as a terminal or a map. A page that needs Go `data`, its own `meta`, a server-rendered `head` or skeleton stays `page.tsx` and imports the browser-only part from a `*.client.tsx` file.

## Generated modules

While the routes folder exists, the plugin serves these, so the app writes no route table and no entries:

| Module                              | What it exports                                                                                                     |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `virtual:gosolid/routes`            | `routes`: every route with its id, Go pattern, layouts, `error.tsx` modules and page, `not-found` included. The browser imports each module lazily, so each is its own chunk; the server bundle imports them all statically. |
| `virtual:gosolid/assets`            | The page's URLs for `@lunarhue/gosolid/server`: the hashed entry, its CSS, and the chunks the entry, each route and each dynamic import need, read from `dist/client/.vite/manifest.json`. In dev, `/@vite/client`, the entry Vite serves, each imported stylesheet as `<path>?direct`, and the URL of each `lazy()` module. |
| `virtual:gosolid/entry-client.tsx`  | The browser entry, used when `clientEntry` doesn't exist. It calls `hydrateApp()` from `@lunarhue/gosolid/client`. |
| `virtual:gosolid/entry-server.tsx`  | The server entry, used when `ssrEntry` doesn't exist. It calls `createServerEntry()` from `@lunarhue/gosolid/server`. |

The root layout, `src/routes/layout.tsx`, shapes both generated entries. Its default export renders once around every view, and the page view keeps it mounted across navigations. Its optional `export function Document(props: DocumentProps)` renders the `<html>` around `#app` on the server; the plugin drops `Document`, and the imports only it uses, from the browser build. The stylesheets and assets those imports lead to stay, so `import styles from "./document.module.css"` and `import icon from "./icon.svg?url"` work in `Document`. Stylesheets that a `*.server` module imports aren't linked. Two kinds of URL in `Document` can point at a file the browser build doesn't have. A `./print.css?url` import breaks when the two builds write that stylesheet differently, as with `build.minify: false` or an older `build.target`. The files that a `?inline` stylesheet names in `url()` aren't emitted unless browser code uses them too. See the [router's README](../router/README.md#the-root-layout-and-the-document).

| Option                  | What it does                                                                                                     |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `unsafeHydrateDocument` | Hydrates the whole `document` instead of `#app`. The root layout's default export renders `<html>` with `<Head />` and `<Scripts />`, and `Document` is ignored. Fails with GS414 without a root layout. |

GoSolid 0.1's `src/root.tsx` and `src/app.tsx` are no longer read. While either exists beside the routes folder, the generated entries fail with GS413 and say where its content goes.

Adding or removing a route in dev reloads the browser with the new modules.

To own an entry, write `src/entry-client.tsx` or `src/entry-server.tsx`; the plugin builds it instead and still serves the virtual modules. Add `/// <reference types="@lunarhue/gosolid-vite/client" />` (or include `"@lunarhue/gosolid-vite/client"` in `tsconfig.json`'s `types`) so TypeScript types `virtual:gosolid/routes` and `virtual:gosolid/assets` without custom `.d.ts` shims:

```ts
// src/entry-client.tsx
import { hydrateApp } from "@lunarhue/gosolid/client";
import { routes } from "virtual:gosolid/routes";

// Anything the browser must do before it hydrates goes here.
void hydrateApp({ routes, hot: import.meta.hot });
```

A custom `src/entry-server.tsx` passes the root layout's exports itself: `import * as layout from "./routes/layout.tsx"`, then `createServerEntry({ routes, assets, layout })`.

## Route types

The plugin writes these, and rewrites a file only when its content changes, so `tsc --watch` and editors don't see churn:

| File                                   | What it holds                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `.gosolid/routes.gen.d.ts`             | Every page route in `RouteRegistry`, keyed by id (`"/machines/[id]"`), with its `params`, `search`, effective `meta` and `contract`. |
| `.gosolid/types/<folder>/$types.d.ts`  | `PageProps`, `LayoutProps`, `NotFoundProps` or `ErrorProps` for the files in that folder of `src/routes`. A folder with a page also gets its `RouteId`. |
| `.gosolid/context.gen.d.ts`            | `InferContext`, re-exported from `@lunarhue/gosolid`, which the `$types` files use.                    |
| `<name>.d.client.ts`, beside `<name>.client.tsx` | The component's `fallback` prop and `preload()`. See [Client components](#client-components). |
| `.gosolid/capabilities.gen.d.ts`       | `ServerCapabilities` and `ServerMiddleware` from the Go registrations. `gosolid gen` writes it, not the plugin, though the `go` option runs it. |

A page's `data` holds reads of the keys in its own `route.data`, and a layout's `data` those of its own: `LayoutProps["data"]` is `InferData<typeof Layout>`. In `routes.json` a layout's keys sit in the data of every route under it as `$layout[i].key`, `i` being the layout's index in `layouts`, so they never collide with the page's keys or another layout's. Keys starting with `$` are otherwise reserved, and the build fails on one.

A page's `context` has one key per middleware named in the `route.meta` of the page or any layout above it, typed from `ServerMiddleware`. A page with no `auth` layout above it has no `props.context.auth`, and reading it is a compile error. When a route goes away, its `$types.d.ts` goes too.

Point `tsconfig.json` at them. `rootDirs` lets `./$types` in a route file resolve to the generated file. tsc skips dot-folders when it expands `include`, so name `.gosolid/` itself:

```jsonc
{
  "compilerOptions": {
    "rootDirs": ["src/routes", ".gosolid/types"],
    "allowArbitraryExtensions": true
  },
  "include": ["src", ".gosolid/*.d.ts"]
}
```

```tsx
// src/routes/(authed)/machines/[id]/page.tsx
import type { PageProps } from "./$types";

export default function MachinePage(props: PageProps) {
  return <h1>{props.params.id}</h1>;
}
```

`RouteId` in `./$types` is the id of the folder's own page, here `"/machines/[id]"`. The `RouteId` that `@lunarhue/gosolid` exports is the union of every route's.

An entry's `meta` is the type of what `routes.json` holds for the route: the meta of its layouts and page, merged, with literal values. `RouteMeta<R>` reads it. See [Route meta types](https://github.com/LunarHUE/gosolid/blob/main/packages/router/README.md#route-meta-types).

A page may export a type named `RouteContract`, and the registry carries it as the route's `contract`. See [Route contracts](https://github.com/LunarHUE/gosolid/blob/main/packages/router/README.md#route-contracts). The registry names the type by import, so adding or changing a contract takes effect without running typegen again. The line has a `@ts-ignore`, because TypeScript reports a page that exports none.

Besides `gosolid` and its option types, the package ships a `gosolid-vite` CLI for generating `.gosolid/` route types and `*.d.client.ts` files in CI or editor tasks without starting Vite:

```sh
bunx gosolid-vite types
bunx gosolid-vite types --routes app/routes --out .gosolid
```

It also exports `scanRoutes`, `buildRouteManifest`, `serializeRouteManifest`, `generateRouteTypes` and `writeRouteTypes`, with their types, for tools that need the route table without a Vite build:

```ts
import { buildRouteManifest, scanRoutes, serializeRouteManifest } from "@lunarhue/gosolid-vite";

const manifest = buildRouteManifest(scanRoutes("src/routes"), (module) => loaded.get(module));
writeFileSync("dist/routes.json", serializeRouteManifest(manifest));
```

`generateRouteTypes(scanned, options)` returns the route type files as `{ path, content }` without writing anything, and `writeRouteTypes(root, scanned, options)` writes them the way the plugin does.

The second argument of `buildRouteManifest` returns a page's or layout's exports, and it reads `route.meta` and `route.data` from them. A route's `meta` merges its layouts' `meta`, outermost first, then its own. The order of the merged keys is the order Go runs the middlewares in, so write the string `serializeRouteManifest` returns to `routes.json` as it is, and don't pass it through a tool that sorts keys. A module that still exports `meta` or `data` on its own fails the build with a pointer to `defineRoute`.

## Builds

With a server entry, `vite build` builds the client first and then the server bundle, which reads the client's manifest:

| Output                | What it is                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `dist/client/`        | ES modules for the browser under hashed names, one chunk per dynamic import, with `.vite/manifest.json` and `.vite/gosolid-assets.json`. Go serves it at `/_client/`, and the plugin sets that `base` unless the config sets its own. |
| `dist/ssr.js`         | One IIFE with every dependency inlined, ES2023, for quickjs-ng. It sets `globalThis.__render`. |
| `dist/routes.json`    | The route table Go embeds, with each route's merged `meta` and its `data` descriptors.        |

The server bundle resolves packages with the `worker` condition, which is where Solid keeps its server build. QuickJS has no Node APIs, so an import of a Node built-in such as `node:fs` fails the build. To read `route.meta` and `route.data`, the build runs each route module once in a short-lived Vite dev server.

## Client and server modules

QuickJS has no DOM. The plugin keeps browser code out of `ssr.js`, and server code out of the browser, by file name:

| Module                                        | Rule                                                                                                 |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `*.client.tsx`                                | A browser-only component. A default import becomes a `clientOnly()` component. Any other static import from a module the server runs fails the build or dev request (`GS101`). |
| `*.client.ts`                                 | Browser-only code. A static import from a module the server runs fails the build or dev request. |
| `*.server.ts`, `*.server.tsx`, the server entry | Server only. An import from the browser build fails the build or dev request. The root layout's `Document` export is dropped from the browser build. |

`import type` crosses either way. Without `"use client"` / `"use server"` directives, GoSolid uses six clear rules for the SSR boundary:

1. Code runs on both server and browser unless scoped.
2. Browser side effects go in `onSettled()` or the **second** function of `createEffect(compute, effect)` (Solid 2 runs the first `compute` function during SSR via `serverEffect`; `createRenderEffect` runs both).
3. Inline browser-only JSX goes inside `<ClientOnly fallback={...}>` (or checks `createHydrated()`).
4. A component whose module reads browser globals at import time lives in a `*.client.tsx` file and is imported by its default.
5. An entirely browser-rendered route is named `page.client.tsx`.
6. Server-only code lives in `*.server.ts`, `src/root.tsx`, or a Go capability.

```tsx
import { ClientOnly } from "@lunarhue/gosolid";
import { isServer } from "@solidjs/web";
import Terminal from "./Terminal.client";

// Inline browser-only JSX: server and hydrating client render the fallback.
<ClientOnly fallback={<div class="skeleton" />}>
  <Sparkline width={window.innerWidth} />
</ClientOnly>;

// A browser-only component: ssr.js renders the fallback and never holds the module.
<Terminal session="s1" fallback={<pre>Connecting…</pre>} />;

// Any code: isServer is the constant true in ssr.js, so this branch and its import are dropped.
if (!isServer) {
  const { track } = await import("./analytics.client");
  track();
}

// A whole route: name it page.client.tsx.
```

In the server bundle the plugin removes the loader from each `clientOnly()` call, so the module it imports never enters `ssr.js`. A dynamic import of a `*.client` module that the bundler can't drop fails the build too. When a render fails on a browser-only (`GS820`), Node (`GS821`), or omitted Web Platform (`GS822`) global, Go attaches a one-line diagnosis to the log and dev error overlay, distinguishing `createEffect` (`serverEffect`) reads from import-time reads. Note also: use Solid's `createUniqueId()` rather than `crypto.randomUUID()` for hydrated element IDs, and pass an explicit `timeZone` when formatting dates so SSR and client output match.

### Client components

In a module that runs on both sides, the plugin reads

```tsx
import Chart from "./Chart.client";
```

as

```tsx
const Chart = clientOnly(() => import("./Chart.client"));
```

whenever the import resolves to a `*.client.tsx` file, through an alias or not. The server and the hydrating browser render `fallback`, or nothing without one. The browser then loads the component's chunk and swaps it in. A failed load throws to the nearest `error.tsx`. `Chart.preload()` starts the load early.

Every module that imports the component this way shares it. Once one route has preloaded or shown `Chart`, the next route to render it skips `fallback`.

```tsx
<div onPointerEnter={() => void Chart.preload()}>
  <Chart series={series()} fallback={<div class="h-64" />} />
</div>
```

What the plugin does with each import of a `*.client.tsx` file in such a module:

| Import                                             | Result                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `import Chart from`, `import { default as Chart } from` | A `clientOnly()` component.                                                              |
| `import type`, `import { type ChartProps } from`   | Types only. Nothing loads.                                                                   |
| `import { helper } from`, `import * as chart from` | `GS101`. Move shared values to a module without `.client`.                                   |
| `export { default as Chart } from`, `export * from` | `GS101`. In a barrel, write `import Chart from "./Chart.client"`, then `export { Chart }`.   |
| `import "./Chart.client"`                          | `GS101`. Load it inside `if (!isServer) { … }`.                                              |
| `clientOnly(() => import("./Chart.client"))`       | Works as written. Use it for a loader of your own, such as one that picks a named export. Each call loads by itself. |

In a `*.client` module and in `clientEntry`, which only run in the browser, the same import stays static: the component is in the importer's chunk and renders at once. It has the same type there, so `Chart.preload()` works and resolves at once, and `fallback` is accepted, never rendered and never passed on to the component. `export { default as Chart } from "./Chart.client"` works there too.

Write the extension, `./Chart.client.tsx`, to get the component's own type, without `fallback` or `preload()`:

- In a browser-only module it is an ordinary import that the plugin leaves alone. Use it for a component that has a `fallback` prop of its own, which a boundary would keep for itself.
- In a module that runs on both sides it is still a `clientOnly()` component, but `fallback` and `Chart.preload()` are type errors.
- A generic component keeps its type parameters. Through `./List.client`, `<List items={users} row={(user) => …} />` sees `unknown` items, as with `clientOnly()`. To use a generic component with a `fallback`, fix its type in a component of its own:

```tsx
// UserList.client.tsx
import List from "./List.client.tsx";

export default function UserList(props: { users: User[] }) {
  return <List items={props.users} row={(user) => <b>{user.name}</b>} />;
}
```

The extension needs `allowImportingTsExtensions` in `tsconfig.json`.

For types, the plugin and `gosolid-vite types` write `Chart.d.client.ts` beside each `Chart.client.tsx` that has a default export. TypeScript reads that file for `./Chart.client` once `allowArbitraryExtensions` is on, and it adds `fallback` and `preload()` to the component's own props. Without the option, tsc reports TS6263. Set it, and keep the files out of git:

```jsonc
// tsconfig.json
{ "compilerOptions": { "allowArbitraryExtensions": true } }
```

```gitignore
*.d.client.ts
```

- The plugin writes these files under the Vite root only. For a component in another workspace package, use `clientOnly()`.
- `typeof Chart` includes `fallback`, also through `import type`. Export the props type when you need the component's own.
- `(await import("./Chart.client")).default` and `chart.default` from `import * as chart` are typed with `preload()` as well, but they are the component itself. Import the default to use `preload()`.

`clientBoundaries: false` turns all of this off and deletes the generated files. Pass `--no-client-boundaries` to `gosolid-vite types` as well.

The server bundle's pages link the hashed entry with `<script type="module">`, its CSS with `<link rel="stylesheet">`, and every chunk the entry and the matched route's layouts and page import with `<link rel="modulepreload">`, so a cold cache fetches them side by side. Stylesheets are linked in the order their imports run, a page's own after those of the modules it shares. With `build.cssCodeSplit: false`, every page links the one stylesheet Vite writes.

Go serves the files under `assets/` that were named with `[hash]` as immutable, and revalidates every other file, including copies of `public/assets/` and files your own `entryFileNames`, `chunkFileNames` or `assetFileNames` name without a hash. The plugin lists the hashed ones in `dist/client/.vite/gosolid-assets.json`, which Go reads and never serves. It leaves out a file another plugin renames, or emits as late as `generateBundle`, so Go revalidates those too. Embed the build with `//go:embed all:dist`: plain `dist` leaves that file out, and Go then revalidates everything.

In dev, the page links each stylesheet the browser will load, as `<path>?direct`, which Vite answers with the compiled CSS, so a full reload paints styled. The plugin reads the list from the dev `ssr.js` build's module graph: what the entry, the root layout and the components they import bring in, then what each route's layouts, error modules and page add. Like a production build it leaves out stylesheets that `*.server` modules import themselves, and `?inline`, `?raw` and `?url` imports. A `page.client.tsx` isn't in `ssr.js`, so its own stylesheets load with it in the browser. The client entry imports `virtual:gosolid/dev-styles` first, which removes each `?direct` link once Vite has injected its `<style>` for the same file, so CSS hot updates aren't shadowed by the copy the server rendered.

An asset imported directly from JavaScript has the same URL in the dev `ssr.js` as in the browser, such as `/src/assets/logo.png`. URLs inside a stylesheet imported with `?inline` can still point at production filenames in dev SSR. The dev server's URLs all start with Vite's `base`. Go serves the client at `/_client/`, so that is the only `base` besides the default that works in dev and in production.

Without a server entry or a routes folder the plugin leaves the build config alone.

## Dev endpoints

Go's dev mode (`GOSOLID_DEV=http://127.0.0.1:5173`) reads these from the Vite dev server:

| Endpoint                          | What it does                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /__gosolid/routes.json`      | The live route table.                                                                                      |
| `GET /__gosolid/ssr.js`           | The server bundle, built the same way as `dist/ssr.js`. 404 while there is neither an `ssrEntry` nor a routes folder. |
| `GET /__gosolid/ssr.js?route=<id>` | The same bundle with only the routes named, one `route` parameter per route id, plus the not-found route. Go asks for this one. |
| `GET /__gosolid/serves?url=`      | Answers 204 when Vite serves the file at that URL as a module, or the URL is `/__open-in-editor`, and 404 when the path is Go's. A Go server opened directly asks it before forwarding either one. |
| `GET /__gosolid/serves?public=`   | Answers 204 when `public/` has a file at that path and 404 when it doesn't.                                |
| `GET /__gosolid/public/<path>`    | The file at that path in `public/`. Go asks for it once its own rules have run.                            |
| `POST /__gosolid/server-ready`    | Sends browsers the `gosolid:server-restarted` HMR event, with `{ timestamp }`, and answers 204.            |
| `POST /__gosolid/symbolicate`     | Rewrites QuickJS `ssr.js:L:C` stack frames to original source paths using the dev bundle's in-memory source map. `stack` has paths from the app root, `overlay` absolute ones for Vite's error overlay. |

Every change to a file Vite watches, apart from `generatedDir` and `outDir`, starts a new revision. Both GET endpoints send it as `X-GoSolid-SSR-Rev` and as the `ETag`, and answer 304 when `If-None-Match` names the current one. The bundle is built on the first request after a change, not on every save.

Go builds one runtime per set of routes a page shows, from `ssr.js?route=`. The first render of `/machines/[id]` after a change builds a bundle with that route's page, its layouts and error modules, and `not-found.tsx`, and leaves the app's other routes out. The bundle still lists every route's path, without its modules, so `href()` and `<Link>` follow the trailing-slash policy for links to them. A custom server entry has to pass on the `routes` array itself for that, not a copy. Each set of routes is built once per revision, and requests for the same set share the build. On a 100-route app this halves the cold build and the rebuild after an edit, since both scale with the page's routes instead of the app's.

## The Go server in dev

With the `go` option, `vite` runs the whole dev loop:

```ts
gosolid({ go: { pkg: "./cmd/web", args: ["--addr", "127.0.0.1:8080"] } });
```

Once Vite is listening, the dev server runs `gosolid gen` into `.gosolid/capabilities.gen.d.ts`, builds the package to `.gosolid/tmp/server` and starts it with `GOSOLID_DEV` set to Vite's bound address and `GOSOLID_LOG_FORMAT=json`. Go's log lines come out through Vite's logger (see [Dev logging](#dev-logging)). When a watched file changes it does all three again, sends the old server SIGTERM (SIGKILL after 5 seconds) and starts the new one. A failed build is logged and the old server keeps running. The server stops when Vite closes or gets SIGINT or SIGTERM.

While the server runs, its PID and binary path are in `.gosolid/tmp/server.pid`. If Vite dies without stopping it (`SIGKILL`, a closed terminal, a cancelled task), the server keeps the port and the next `vite` would fail with `bind: address already in use`. So before the first build, the plugin reads that file and stops the server it names, SIGTERM to its process group and SIGKILL after 5 seconds. It checks first that the PID still runs `.gosolid/tmp/server`, through `/proc/<pid>/exe` on Linux and `ps` elsewhere, so a PID the system has since given to another program is never signalled. `gosolid stop` does the same by hand. Neither works on Windows, where the plugin doesn't write the file.

Every request Vite doesn't answer itself is proxied to Go, so open Vite's port. Vite serves `/@vite/`, `/@fs/`, `/@id/`, `/src/`, `/node_modules/`, `/_client/`, `/__gosolid/` and `/__open-in-editor`, plus any other file under the Vite root that the app imports, such as `lib/helper.ts`, `data/items.json` or a page under `routesDir: "routes"`. A Go route can share a folder's name: `/data/report` still reaches Go, and so does a file the app never imports, or an imported one opened as a page.

Files in `public/` go through Go too, so `WithRedirect`, `WithProxy`, `WithRewrite`, your own handlers and routes without params come before them, as in production. Go then gets the file from Vite. It leaves out what a build doesn't serve from the site root: `assets/`, dotfiles, `index.html`, and a `.br` or `.gz` next to the file it compresses.

Dotfiles include `public/.well-known/`, which is a 404 in dev and in production. To serve `/.well-known/security.txt`, keep the file at `public/security.txt` and add `gosolid.WithRewrite("/.well-known/security.txt", "/security.txt")` in Go.

Go has 30 seconds to send response headers before the proxy drops the request and answers 502. After the headers, a response can stay quiet for any length of time, so event streams and long polls work in dev. If Go cuts a response off partway, the proxy cuts the client off too, as in production.

Vite's CORS middleware runs before the proxy and answers every `OPTIONS` request with a 204, so your Go handlers and `WithProxy` upstreams never see one in dev. It also adds `Access-Control-Allow-Origin` to Go's responses when the request comes from a local origin (`localhost`, `*.localhost`, `127.0.0.1` or `[::1]`), which can hide a missing header until production. If Go handles `OPTIONS` or CORS, turn Vite's off:

```ts
// vite.config.ts
export default defineConfig({
  server: { cors: false },
  // plugins: [...]
});
```

Keep imported files and Go endpoints on distinct URLs. If a route imports `data/items.json`, a browser `fetch("/data/items.json")` can get that file from Vite in dev even when Go handles the same URL in production. Use a separate endpoint such as `/api/items`.

| `go` option | Default          | What it sets                                                                                                   |
| ----------- | ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `dir`       | `.`              | The Go module, relative to the Vite root. Commands run here.                                                   |
| `pkg`       | `.`              | The package to build, relative to `dir`.                                                                       |
| `addr`      | `127.0.0.1:8080` | Where Go listens, and so where Vite proxies. The plugin doesn't pass it to Go: use `args` if your server takes a flag. |
| `args`      | none             | Arguments for the Go server.                                                                                   |
| `tags`      | none             | More Go build tags, as a list or a comma-separated string, for the server and for `gosolid gen`. The server also gets `gosolid_dev`, and `-tags` in `GOFLAGS` is kept, whether the environment or `go env -w` sets it. The plugin reads `GOFLAGS` once, so restart Vite after changing it. A string `gen` command doesn't get them. When you run `gosolid gen` yourself, set `GOFLAGS=-tags=...`. |
| `watch`     | none             | More globs (`**`, `*`, `?`, `{a,b}`), folders or files, relative to `dir`, that rebuild, for files the server reads at runtime. The package graph is watched already (see below). Folders that `dir`'s `.gitignore` ignores, and anything under `.git`, `node_modules`, `.gosolid` or `dist`, are skipped, and symlinks are never followed. |
| `gen`       | `true`           | `true` runs `gosolid gen` on `pkg` from the `PATH`, or through `go run` when it isn't there, into `.gosolid/capabilities.gen.d.ts`. `{ pkg, out }` runs the same command on another package, relative to `dir`, or into another file, relative to the Vite root. A string runs that shell command from the Vite root instead. `false` skips codegen. |
| `external`  | none             | The URL of a Go server you run yourself, under Delve or `air`. Vite proxies to it and runs codegen, but doesn't build or start Go. |

`GOSOLID_GO_SERVER=http://127.0.0.1:8080 vite` does what `external` does without touching the config, and turns the proxy on even when `go` isn't set. Start that server with `GOSOLID_DEV` pointing at Vite.

The dev server watches what the server is really built from rather than everything under `dir`, so a `go.mod` at the root of a big monorepo doesn't make it crawl unrelated folders. It runs `go list -deps -e -json=Dir,Standard,Module,EmbedFiles,EmbedPatterns -tags=gosolid_dev,...` on `pkg`, and on `gen.pkg` when codegen analyzes another package, and watches the folder of each package in your own modules (the main module, `go.work` modules and folders a `replace` points at), each without its subfolders, for `.go` files other than `*_test.go`. A package the server imports is watched even when its folder is named `dist` or is inside one. The standard library and the module cache aren't watched. It also watches the files and folders each package's `//go:embed` patterns cover, apart from those under `.git`, `node_modules`, `.gosolid` or `dist` in `dir`, so writing an embedded client build doesn't restart the server. It watches the `go.mod` and `go.sum` of those modules, and `go.work` and `go.work.sum`. The list is refreshed after every rebuild, so a new import, or a change to `go.mod` or `go.work`, is picked up. These folders are watched with Node's `fs.watch`, not Vite's recursive watcher. Files the server reads at runtime, outside `//go:embed`, go in `watch`.

The `go` option needs Vite's own HTTP server, so it does nothing in middleware mode apart from the proxy.

The package ships ESM only.

## Dev logging

The plugin prints Vite, the Go supervisor, the Go server's `slog` records, JS `console.*` output from SSR and from the browser, and the request log in one format. Each line starts with a 4-character source badge:

```text
  vite  ✓ ready in 567ms
  go    ○ building .gosolid/tmp/server...
  go    ✓ gen .gosolid/capabilities.gen.d.ts in 614ms
  go    ✓ ready in 2.1s  (http://127.0.0.1:8080)
  go    INFO  listening  addr=http://127.0.0.1:8080 build=dev
  ssr   ✓ ready /machines/[id] in 99ms
  ssr   LOG   hello world
  http  GET   /              200 in 8ms   (compile: 1ms, auth: 0ms, shell: 6ms, render: 7ms)
  http  DATA  /machines/m1   200 in 14ms  (auth: 1ms, data: 13ms)
  http  GET   /settings      302 in 1ms   (auth: -> /login?next=/settings)
  vite  ↻ hmr  src/routes/page.tsx
  web   LOG   clicked machine m1
  web   WARN  hydration mismatch on <span>

  go    ○ rebuilding (app.go)...
  go    ✓ gen unchanged in 18ms
  go    ✗ gosolid[GS409]: build failed (exit 1)
        │ # example.com/app
        │ ./app.go:42:9: undefined: machineID
  go    ○ the previous server keeps running
```

The Go server should log through `slog`. The plugin reads the JSON records it asks for with `GOSOLID_LOG_FORMAT=json`, and also Go's plain `2026/12/01 05:06:42 INFO msg k=v` format, so `slog` calls made before `slog.SetDefault` still get the `go` badge. Records with `source=ssr`, which the QuickJS engine adds to console output, get the `ssr` badge.

`log.timings` sets how much timing a request line shows, and `GOSOLID_LOG_TIMINGS` overrides it:

| `timings`   | Shows                                                         |
| ----------- | ------------------------------------------------------------- |
| `render`    | The render time, or the data time on `/_data`.                |
| `summary`   | The default. Adds compile, the streamed shell and middleware. |
| `detailed`  | Every middleware and every loader.                            |
| `off`       | The status and total time only.                               |

Requests for `/_client/`, `/@vite/`, `/@fs/`, `/@id/`, `/src/` and `/node_modules/` stay hidden unless `log.assets` is `true`. Go output that isn't a log record, such as a panic or `listen tcp 127.0.0.1:8080: bind: address already in use`, gets the `go` badge and a `│` gutter, red and logged as an error when it comes on stderr. A failed `go build`, `gosolid gen` or custom `go.gen` command prints its output under the red `✗` line in a red gutter, with `file:line:col` left whole so the terminal can link it. A custom `go.gen` command's output on success goes under its `✓` line in a dim gutter. Color follows the terminal and `NO_COLOR`. Unless the app sets its own `customLogger`, the plugin also restyles Vite's startup and HMR lines to match and hides the module runner's `(ssr) connected.` message.

```ts
gosolid({ go: {}, log: { timings: "detailed", assets: true } });
```

### Browser console

In `vite` dev, the browser's console shows up in the terminal under the `web` badge. The plugin adds `import "virtual:gosolid/dev-console"` to the top of the client entry, generated or your own, so it also works on pages Go renders. That module wraps `console.log`, `info`, `warn` and `error`, and listens for uncaught errors and unhandled rejections. Each call still reaches DevTools as before, and a copy goes to the dev server over Vite's HMR socket as the `gosolid:client-log` event. Errors arrive with their stack. Objects are sent as JSON three levels deep, with cycles marked `[Circular]`, and a message longer than 8000 characters is cut. Errors that start with `[vite]` stay in DevTools, because Vite logs one each time a send fails and forwarding it would fail again.

| `log.browser` | Forwards                                                            |
| ------------- | ------------------------------------------------------------------- |
| `true`        | The default. `log`, `info`, `warn`, `error` and uncaught errors.    |
| `"errors"`    | `warn`, `error` and uncaught errors.                                |
| `false`       | Nothing. The client entry is left alone.                            |

`vite build` never adds the module, so production bundles don't change.

```ts
gosolid({ log: { browser: "errors" } });
```
