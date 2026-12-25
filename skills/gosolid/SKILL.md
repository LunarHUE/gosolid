---
name: gosolid
description: Build, debug and change GoSolid apps, where Solid 2.0 pages render in a Go server through QuickJS. Use when code imports @lunarhue/gosolid, @lunarhue/gosolid/router, @lunarhue/gosolid-vite or github.com/lunarhue/gosolid/go/gosolid; when editing file-system routes (page.tsx, page.client.tsx, layout.tsx, error.tsx, not-found.tsx, [param], [...splat], [[...optional]], (group)), export const route = defineRoute({ meta, search, data, head }), cap(), optional(), param(), query(), .gosolid/capabilities.gen.d.ts or other .gosolid/ types; when wiring app.Handle, app.Use, NewLoader, NewMiddleware, WithRedirect, WithRewrite or WithProxy in Go; or when a build, dev server, test or log shows an error starting with gosolid[GSnnn], such as gosolid[GS101] or gosolid[GS901].
---

# GoSolid

This file says how the pieces fit and where to look. It does not list the API. Read the types and docs named under "Where the source of truth lives" before you write code against them.

## Mental model

1. Routes are files under `src/routes/`. A folder is a URL segment: `[id]` is a param, `[...rest]` a splat, `[[...rest]]` a splat that also matches the folder above it (`params.rest` is `""` there), `(group)` adds no segment. Each folder can hold `page.tsx` (or `page.client.tsx`), `layout.tsx`, `error.tsx`, and at the top `not-found.tsx`.
2. A route module exports its component plus one `route` object from `defineRoute({ meta, search, data, head })`: `meta` (middleware rules), `search` (a schema), `data` (`cap()` calls naming Go capabilities) and `head` (typed `<head>` tags). Every key is optional. A module that still exports `meta` or `data` on its own fails the build (GS311).
3. `@lunarhue/gosolid-vite` scans the routes, writes `.gosolid/` route types, and on `vite build` writes `dist/routes.json`, the client assets and `ssr.js`.
4. `gosolid gen` reads the Go `app.Handle` / `app.Use` calls and writes `.gosolid/capabilities.gen.d.ts`, so `cap("name", input)` is typed from the Go structs. A third argument, `cap("name", input, (read, input) => ...)`, is a read adapter: `props.data` and `head` get what it returns instead of a `DataRead`.
5. The Go binary embeds `dist/`. On a page request it runs the route's middleware, runs the loaders the route declares, and renders `ssr.js` in QuickJS, streaming slow loaders in later.
6. The root `src/routes/layout.tsx` is the whole app shell. Its default export renders once around the page and every `<RouterView>` it holds, and stays mounted across navigations. Its optional `export function Document` renders `<html>` around `#app` on the server only. There is no `root.tsx` or `app.tsx` (GS413), and no entry files unless the app writes its own.
7. Solid hydrates `#app` in the browser. Client navigations fetch `/_data?path=...`, an NDJSON stream of `match`, `context`, `data`, then `done` frames, or a lone `redirect` or `status` frame when middleware denies the request. A loader's same-origin redirect ends the stream with a `redirect` frame. A second `context` frame is for `not-found.tsx`, when it has middleware of its own and a required loader found nothing.
8. In dev, Vite serves the browser and `/__gosolid/*`, and the Go server (`WithDevProxy`) reloads `routes.json` and `ssr.js` from it. Dev mode exists only in binaries built with `-tags gosolid_dev`, which the Vite plugin passes. A production binary given a non-empty `GOSOLID_DEV` fails at `gosolid.New` (GS818).

Go is the only backend. Pages never fetch their own data. They declare it, and Go loads it.

## Invariants and gotchas

Each pair is the wrong way, then the right way.

**Server bundle runs in QuickJS, not Node or a browser.**
- Wrong: `import fs from "node:fs"`, reading `window` at module scope, or reading `window` inside the first function of Solid 2's `createEffect(compute, effect)` (Solid 2 runs `compute` during SSR via `serverEffect`). (GS103, GS806, GS820, GS821, GS822)
- Right: put server work in a Go capability. Put browser side effects in `onSettled()` or the second function of `createEffect()`; wrap inline browser-only JSX in `<ClientOnly>`; guard branches with `isServer` from `@solidjs/web`; put browser-only components in `x.client.tsx` files, or a whole page in `page.client.tsx`. Use Solid's `createUniqueId()` (not `crypto.randomUUID()`) for hydrated DOM IDs.

**The document is the root layout's `Document`, not the layout.**
- Wrong: rendering `<html>` in the root layout's default export, or reactive state in `Document`. Hydration covers `#app` only, and `Document` never runs in the browser.
- Right: `export function Document(props: DocumentProps)` with `<Head />` and `{props.children}`, from `@lunarhue/gosolid/router`. For reactive `<html>` attributes, set `unsafeHydrateDocument: true` on the plugin and render `<html>`, `<Head />` and `<Scripts />` in the default export.

**`.client` and `.server` are import boundaries.**
- Wrong: a named, namespace or side-effect import or a re-export of `chart.client.tsx` in a page, any static import of a `.client.ts` utility there, or an import of `db.server.ts` from browser code. (GS101, GS102)
- Right: `import Chart from "./chart.client"`, which the Vite plugin turns into a `clientOnly()` component: `<Chart series={s} fallback={<Skeleton />} />` and `Chart.preload()`. Also `clientOnly()` with your own loader, a `page.client.tsx` route, or `import type` for types only. In a `.client` module or the client entry the same import is static and renders at once. Write `./list.client.tsx`, with the extension, for the component's own types, such as a generic's. In a barrel, import the default and then `export { Chart }`. `tsconfig.json` needs `allowArbitraryExtensions`; `*.d.client.ts` files are generated.

**`route.meta` and `route.data` must be JSON.**
- Wrong: `data = { user: cap("user.get", { id: props.id }) }`, `Date` objects, functions, `undefined`. (GS301 to GS310)
- Right: `cap("user.get", { id: param("id"), page: query("page") })`. The build evaluates these exports once; they can't read props.

**Every capability exists on both sides.**
- Wrong: adding `cap("orders.list", {})` in a page with no Go handler. (GS814, GS812)
- Right: `app.Handle("orders.list", gosolid.NewLoader(...))` in Go, run `gosolid gen`, then use `cap()`. Middleware named in `meta` needs `app.Use`. (GS815)
- Names: dot-separated parts of letters, digits, `_` and `-`, each starting with a letter. Register each once; Go panics otherwise. (GS7xx)

**Loaders are required unless wrapped in `optional()`.**
- Wrong: `if (props.data.machine.error()) throw ...` in a page, or an unwrapped key for a side panel whose failure would replace the whole page.
- Right: return `gosolid.ErrNotFound` from Go and let the router show `not-found.tsx` with a 404; any other error shows the nearest `error.tsx` with a 500. Write `metrics: optional(cap(...))` when the page works without the key, and read `props.data.metrics.error()` there. A key that decides the status must be read outside `<Loading>` or in `head`, since the status goes out with the shell.

**Loader errors reach the client as opaque codes.**
- Wrong: showing the Go error text, or matching on `error.message`.
- Right: branch on `DataLoadError.code` (`not_found`, `forbidden`, `timeout`, ...). The real error is in the Go log. The message starts with `gosolid[GS601]:`.

**Middleware controls the response with values, not writes.**
- Wrong: writing to the `ResponseWriter` in a middleware, or returning a bare error to redirect.
- Right: return `gosolid.Redirect("/login")`, `gosolid.ExternalRedirect(url)` or `gosolid.Status(403)`, wrapped or not. `ExternalRedirect` works only when the browser loads the page from the server. For a loader redirect, read its key outside `<Loading>` or in `route.head` so the shell waits. After a `<Link>` or `navigate()`, middleware that returns it gives status 500 and a loader fails with `loader_failed`. Use a plain `<a>` to such a route, or `Redirect` to a page on the app that links out. (GS817, GS902, GS906)

**Middleware keeps server state out of the page.**
- Wrong: returning a session token, a database handle or a full user record as the value the page gets, since `props.context` is serialized into the HTML and the `/_data` context frame.
- Right: `gosolid.NewMiddleware(func(ctx, r, rule R) (S, C, error))`. Loaders read the server value `S` with `mw.FromContext(ctx)`; only `C` reaches `props.context` and the generated types. Use `gosolid.NoClient` for `C` when the page needs nothing.

**Redirects, rewrites and API proxies are `gosolid.New` options.**
- Wrong: wrapping the App in a handler that edits `r.URL.Path`, proxying `/api` with a hand-built `ReverseProxy` and `Director`, or a catch-all route whose middleware redirects. Each copy drifts between dev and production, and a hand-written redirect is an open-redirect risk.
- Right: `gosolid.WithRedirect(from, to, status)`, `gosolid.WithProxy(prefix, target, gosolid.ProxyConfig{...})` and `gosolid.WithRewrite(from, to)`. After path validation (GS901) they run in that order, first match wins in each list, before `/_client`, `/_data` and SSR. Rules skip `/_data` and `/_client/` unless they name them, so `<Link>` and `navigate()` never see a redirect rule. Link to the new path, or use a plain `<a>`. If clicks on an old path that has a route must redirect too, return `gosolid.Redirect` from its middleware or loader. A rewrite changes what Go renders but not the browser URL the client router matches, so after hydration the page loads data for the browser URL. Rewrite static files, or pages whose output ignores every param and query value the rewrite changes. For an alias such as `/books/featured`, redirect or resolve it in the loader. (GS823, GS824, GS825, GS902)

**The trailing slash is one Go option.**
- Wrong: appending `/` to hrefs by hand, or a `WithRedirect` rule per page.
- Right: `gosolid.WithTrailingSlash(gosolid.TrailingSlashAlways)`, or `TrailingSlashPreserve`. The default, `TrailingSlashRedirect`, sends `/machines/` to `/machines`. Links, `href()` and client navigation follow it with no client setting. Call `href()` where you render, not at module scope. Under `Always`, write rules for page paths with the slash. (GS826)

**Search schemas are sync Standard Schema.**
- Wrong: an async refinement, or parsing `location.search` by hand, or building a query string with `URLSearchParams` to push. (GS508)
- Right: a sync Valibot, Zod or ArkType schema as `route.search`, read with `props.search()` or `useSearchParam`, and changed with `navigate(".", { search: (prev) => ({ ...prev, page: 2 }) })` or `<Link to="." search={...}>`.

**Generated files are outputs.**
- Wrong: editing `.gosolid/**` (including `capabilities.gen.d.ts`) or `dist/routes.json`.
- Right: change the Go registrations or route files and rebuild. `import type { PageProps } from "./$types"` resolves through `rootDirs` in `tsconfig.json`.

**Solid 2.0 is not Solid 1.x.** Don't restate or guess its rules. Read `node_modules/solid-js/skills/solid-2.0/SKILL.md` (and `solid-2.0-cheatsheet/`, `reactivity-diagnostics/` next to it) before writing components.

## Where the source of truth lives

Read these instead of trusting memory. Paths are from the app root; in a pnpm monorepo, look under the app's own `node_modules`.

TypeScript API, with doc comments:
- `node_modules/@lunarhue/gosolid/dist/index.d.ts`: route authoring (`defineRoute`, `cap`, `param`, `query`, `clientOnly`, wire types).
- `node_modules/@lunarhue/gosolid/dist/router.d.ts`: `<Link>`, `useNavigate`, `useSearchParam`, `useParams`, views, guards, revalidation.
- `node_modules/@lunarhue/gosolid/dist/server.d.ts` and `client.d.ts`: `createServerEntry`, `<Head>`, `<Scripts>`, `DocumentProps`, `hydrateApp`.
- `node_modules/@lunarhue/gosolid/dist/data.d.ts`: the data client, `DataLoadError`, NDJSON parsing.
- `node_modules/@lunarhue/gosolid-vite/dist/index.d.ts`: `gosolid()` plugin options (`routesDir`, `ssrEntry`, `clientEntry`, `go`, ...).
- `node_modules/@lunarhue/gosolid/README.md` and `node_modules/@lunarhue/gosolid-vite/README.md`: how the parts are meant to be used.

Generated for this app:
- `.gosolid/types/<folder>/$types.d.ts`: `PageProps`, `LayoutProps`, `ErrorProps`, `NotFoundProps` per folder, and `RouteId` for a folder with a page.
- `.gosolid/routes.gen.d.ts`: the route registry that types `href()`, `<Link>`, `RouteMeta<R>` and `RouteContract<R>`.
- `.gosolid/capabilities.gen.d.ts`: capability names, inputs and outputs from Go.
- `dist/routes.json`: what Go loads, after `vite build`.

Go:
- `go doc github.com/lunarhue/gosolid/go/gosolid` for the package, `go doc github.com/lunarhue/gosolid/go/gosolid.App` for one symbol.
- `go doc github.com/lunarhue/gosolid/go/engine/quickjs` for the SSR engine and its `Config`: `Extensions` (`quickjs.DefineExtension`) adds Go functions that SSR code calls through a JS prelude, `Crypto` makes `crypto.randomUUID` deterministic in snapshot tests, and `Clock` (`quickjs.ClockFunc`) pins `Date` and `performance.now()` for them.
- `go doc github.com/lunarhue/gosolid/go/runtime/ipc` for rendering in a separate worker process when the server is built with `CGO_ENABLED=0`.

Commands (the scaffold's `package.json` has them as `dev` and `build`):
- `vite`: dev server; with the plugin's `go` option it also builds and restarts the Go server.
- `go run github.com/lunarhue/gosolid/go/cmd/gosolid gen`: rewrites `.gosolid/capabilities.gen.d.ts` from Go.
- `go run github.com/lunarhue/gosolid/go/cmd/gosolid stop`: stops a dev Go server a killed `vite` left holding its port. `vite` does this itself on start.
- `vite build && go build`: `dist/` first, because the Go binary embeds it.

Errors:
- `node_modules/@lunarhue/gosolid/ERRORS.md`: every `gosolid[GSnnn]` code with cause, fix and source file.

## Debugging flow

1. Find the code in the message: `gosolid[GS205]: src/routes/admin/not-found.tsx: ...`. Go wraps errors, so the code may sit after a prefix like `route "x": `.
2. Look up `## GS205` in `node_modules/@lunarhue/gosolid/ERRORS.md`. The first digit says the layer: 1 imports, 2 routes, 3 manifest, 4 build/dev, 5 router, 6 data stream, 7 Go registration, 8 Go config/runtime, 9 Go request validation.
3. Apply its Fix. If that doesn't explain it, read the check in its Source file (the package's `dist/` file of the same name, or `go doc` for Go).
4. No code in the message? It came from Solid, Vite, Go or your own code. For reactivity warnings use the Solid skill above; for a failed render, read the Go log line `gosolid: render failed`.
5. In Go, test with `errors.Is(err, gosolid.ErrBadPath)` and the other sentinels, never by string.
