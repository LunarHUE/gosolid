# peek-graphql

A fleet dashboard that opens machines and alerts in peek drawers stacked over the page, and loads every route through a GraphQL server function. It shows three things the router core leaves to the app:

- **Peeks.** The drawers live in the URL as `?p=` values. Each one is an ordinary `<RouterView>`, and the page behind them never renders again while they open, stack and close.
- **A GraphQL adapter.** Go registers one `graphql` server function. On the client, `defineCallHooks("graphql", { hydrate })` merges every result into a normalized cache, so when a peek polls a machine, the table behind it updates too.
- **A backend split.** The web server reaches the data only through a `Backend` interface: in process for the single production binary, or over HTTP to a separate API server in dev.

## Run it

After `bun install` at the repo root:

```sh
cd examples/peek-graphql
bun run build:app      # gosolid gen, vite build, then bin/server and bin/api
bun run start          # bin/server on http://127.0.0.1:8080, backend in process
```

That is the production shape: one binary, the Vite build embedded, and GraphQL running as function calls in the same process.

To put the backend behind HTTP, as you would when developing against a remote or staging API server, run:

```sh
bun run api                                    # cmd/api: GraphQL on http://127.0.0.1:8081/graphql
API_URL=http://127.0.0.1:8081 bun run dev      # Vite on :5173, which builds and runs Go on :8080
```

Open http://127.0.0.1:5173. Vite rebuilds and restarts the Go server when a `.go` file changes, and the Go server sends every query to the API server. `bin/server -api http://127.0.0.1:8081` does the same without Vite. Stop the API server and the routes fail with `loader_failed`, while the web server keeps running.

`bun run e2e` runs the Playwright suite against `bin/server`, so build it first. `E2E_BASE_URL=http://127.0.0.1:5173 bun run e2e` runs it against the dev servers instead.

## Peeks

`/alerts?p=/machines/m1&p=/alerts/a1` is the alerts page with machine m1 in a drawer and alert a1 in a second drawer on top of it.

On the server, `webui.Views` is the `app.ResolveViews` function. It returns the page view at the request's path and a `peek-0`, `peek-1` and so on for each `?p=` value. Each value must be a same-origin path that `gosolid.ValidatePath` accepts. The first one that isn't ends the stack, and there are at most three. GoSolid then runs the data of every view side by side and renders them all into the first response, so a cold load of `/?p=/machines/m1` arrives with the fleet table and the machine both in the HTML.

On the client, the root layout, `src/routes/layout.tsx`, renders once around the page view: the header, the page, then one drawer per `?p=` value. It stays mounted while peeks come and go. The page view follows the browser's history, `?p=` included, but none of the page's data reads `?p=`, so opening a peek keeps the page's route, data and DOM.

Each drawer holds a `<RouterView>` of its own, with a history from `src/peek.ts` that reads and writes one `?p=` value. A `<Link>` inside a peek moves that peek and closes the ones above it, and Back and Forward step through peeks like any other navigation.

Every view sits under one `<RouterProvider>` and shares its data cache, which keeps one entry per path. **Open as page** pushes the peek's path as the page URL. The page view finds `/machines/m1` already in the cache and renders without a `/_data` request.

`<PeekContext>` and `<PeekIndex>` are plain Solid contexts that the root layout provides above the page and the drawers. `useContext` reaches them from inside a peek like from anywhere else. `<PeekLink>` uses them to open a drawer from the page, or to stack one when it's already inside a drawer.

A page sets its drawer with `route.meta.peek`, which `src/meta.ts` adds to `AppMeta`:

```ts
export const route = defineRoute({ meta: { peek: { width: "md", title: "Machine" } } });
```

Go never reads it. `app.AllowClientMeta("peek")` tells the middleware chain to skip the key.

`src/entry-client.tsx` replaces the generated client entry, which is the place for anything the browser must do before it hydrates. It exists for its scroll manager, which leaves the page where it is when only `?p=` changes. Since it calls `hydrate` itself instead of `hydrateApp`, it also loads the route modules of every `?p=` peek first, because the server rendered those too.

## GraphQL

A route declares its query like any other data:

```ts
export const route = defineRoute({
  data: { machine: gql(MachineQuery, { id: param("id") }) },
});
```

`gql()` is `call("graphql", { query, ...variables })`. Go's input type is `map[string]string`: the document under `query` and each variable under its own name. Because variables are top-level strings, `param()` and `query()` can fill them. The data comes over the usual paths, streamed on a cold load and over `/_data` after that.

`src/graphql.ts` is the adapter. Its `hydrate` hook gets every `graphql` value the router receives, whether from server rendering, a navigation or a preload. It merges each object that has a `__typename` and an `id` into one entry per entity. The function `gql()` passes to `call()` is its read adapter: pages get `props.data.machine.result()`, typed by `MachineQuery` and with each entity's fields replaced by the newest the cache has, instead of a `DataRead<unknown>`. Variables are typed by the document too, so `gql(MachineQuery, { ID: param("id") })` doesn't compile. The **Live** checkbox on a machine revalidates its path every two seconds. The fleet table behind the peek then shows the new CPU without loading its own query again. The server skips the cache and renders from the payload, since a cache there would be shared by every request in the runtime.

## What's where

| File | What it shows |
| --- | --- |
| `main.go` | The web binary: `//go:embed all:dist`, `WithDist`, `WithDevProxy(GOSOLID_DEV)`, the QuickJS factory, the logger, and `-api` / `API_URL` choosing the backend. |
| `cmd/api/main.go` | A stand-alone GraphQL server over the same in-process backend. |
| `backend/` | The `Backend` interface, `InProcessBackend` (graph-gophers/graphql-go over an in-memory fleet), `RemoteBackend` and the HTTP `Handler`. |
| `webui/webui.go` | `webui.New(backend, opts...)`: the `?p=` views, the `graphql` server function and `AllowClientMeta("peek")`. `gosolid gen --pkg ./webui` reads it. |
| `src/routes/layout.tsx` | The root layout: the header, the page, one drawer per peek, and the contexts they share. |
| `src/peek.ts` | `?p=` parsing, the peek histories, `PeekContext` and `PeekIndex`. |
| `src/graphql.ts` | `gql()`, the `hydrate` hook, the normalized cache and `useQuery()`. |
| `src/entry-client.tsx` | Hydration that loads peek routes first and doesn't scroll on `?p=` changes. |
| `src/routes/` | The fleet table, the alerts list, and the machine and alert pages that open as peeks. |
| `e2e/peek.spec.ts` | Cold-load SSR of stacked peeks, opening and closing them, promoting one without `/_data`, and polling across views. |
