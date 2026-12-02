# GoSolid — V1 Architecture Specification

> A Solid 2.0 meta-framework centered around **Go as the single server binary**: streaming SSR, deterministic Go auth/data capabilities, automatic Go → TypeScript typegen, and a composable SPA router — with **no second Node/Bun daemon**.

---

## 1. Core Principles & Non-Goals

### Principles
1. **One Go binary, zero extra daemons.** Go owns HTTP/TLS, routing, auth/RBAC, data execution, and asset serving. Embedded `quickjs-ng` (CGO) runs *only* pure ES2023 Solid 2.0 JSX-to-HTML rendering — never Node I/O, DB drivers, or auth logic.
2. **Always an SPA after initial load.** Cold loads stream real Solid 2.0 HTML + data handoff from Go; subsequent navigations stay client-side over Go's streaming `/_data` endpoint (or a capability's own client transport such as `@live` GraphQL SSE).
3. **Go owns *how*; TypeScript declares *what*.** Go registers pluggable **Capabilities** and **Middlewares**; TypeScript routes declare metadata and data requirements using plain Next.js-style exports.
4. **Inline loading & error handling by default.** Data reads expose reactive `data()`, `status()`, `error()`, and `retry()` — no forced `<Loading>` / `<Errored>` boundaries that duplicate layouts, and no separate `prerenderComponent` skeletons. `<Errored>` remains available as an uncaught-exception crash net.
5. **Composable router core.** Features like stacked peek drawers are *not* baked into core, but core exposes the exact multi-view primitives (`<RouterView>` + `ResolveViews`) so an app can layer peeks cleanly without breaking standard Solid `useContext`.

### Non-Goals for V1
- **Server Actions / Mutations** — deferred to v2 (keep v1 focused on reads, middleware, streaming SSR, hydration, and SPA navigation).
- **V8-isolate edge platforms (Cloudflare Workers / Deno Deploy)** — targets Linux binaries & containers (NixOS nodes, bare metal, Cloud Run, Fly.io, AWS Lambda).
- **Coupling to GraphQL or any specific DB/ORM** — GraphQL is a ~15-line userland capability adapter, not a framework dependency.

---

## 2. System Overview & Request Lifecycle

```mermaid
flowchart LR
  Browser["Browser (Solid 2.0 SPA)"]
  Go["Single Go Binary (gosolid.Handler)"]
  Auth["Go Middleware Chain (auth/RBAC)"]
  Caps["Go Capabilities (Loaders / GraphQL / DB)"]
  QJS["Embedded quickjs-ng Pool (Solid 2.0 renderToStream)"]

  Browser -->|"1. GET /machines/m1 (cold load)"| Go
  Go -->|"2. Match routes.json"| Auth
  Auth -->|"302 / 403 (no JS touched)"| Browser
  Auth -->|"3. Allow + ctx"| Caps
  Caps -->|"4. Parallel goroutines"| QJS
  QJS -->|"5. Stream HTML + $R data chunks"| Browser

  Browser -->|"SPA click: GET /_data?path=/machines/m2"| Go
  Go -->|"Same Auth + Caps"| Caps
  Caps -->|"NDJSON stream (+ BuildID)"| Browser
```

### Cold Load (Streaming SSR)
1. Request hits Go (`GET /machines/m1`).
2. Go resolves views via `ResolveViews` (default: single `"page"` view) and matches each view against embedded `routes.json`.
3. Go executes the merged `meta` middleware chain (`root → layouts → page`) **natively in Go**. Denied requests immediately return `302` or `403` without waking QuickJS.
4. Go kicks off declared `data` capabilities in parallel goroutines (zero waterfall).
5. Go acquires a pooled `quickjs-ng` engine, refreshes the engine's stack top on every C entry (`JS_UpdateStackTop`, no `LockOSThread`), and calls Solid 2.0 `renderToStream` (`hydratable: true`):
   - **Chunk 0** flushes immediately (`<head>`, `<HydrationScript/>`, layout shell, inline pending states or fast-resolved data).
   - As each Go goroutine resolves, Go settles the corresponding JS Promise → Solid flushes HTML fragments + native `$R[...]` hydration data payloads straight to `http.ResponseWriter` (`Flush()`).
6. Browser loads the hashed client entry under `/_client/assets/` (immutable), along with the route's chunks, which `<link rel="modulepreload">` tags in the streamed `<head>` start fetching at once, hydrates in place with **zero re-fetch**, and takes over as an SPA.

### SPA Navigation
1. User clicks `<Link>` (or calls `navigate()`).
2. Client router runs `guardLeave` blockers, aborts any in-flight `/_data` request, updates `history.pushState` (with monotonic `__idx`), and opens `GET /_data?path=...` (unless a capability opts into its own client transport).
3. Go runs the **exact same `meta` middleware chain** and data capabilities:
   - Auth failure returns a structured control frame (`{ "redirect": "/auth/login?next=..." }` or `{ "status": 403 }`).
   - Otherwise, Go streams NDJSON lines (`{"key", "ok", "data"|"error"}`) as each goroutine finishes, cancelling all goroutines immediately if the client disconnects.
4. Client feeds each payload into the capability's `hydrate` hook (or route store) and renders inside the persistent layout shell without full reload.

---

## 3. Go Server SDK (`gosolid`)

### Engine Abstraction
```go
type Runtime interface {
    Render(ctx context.Context, req RenderRequest, data DataFunc, out io.Writer) error
    Close() error
}

// DataFunc loads the data the route of req.Views[view] declares under key.
type DataFunc func(ctx context.Context, view int, key string) (any, error)
```
- **Go resolves SSR data:** `RenderRequest.Routes` carries the route ID and params Go matched for each view, and the runtime asks for data by `(view, key)`. Go looks up the capability and binds its input (`$param`, and `$search` from the request's query for the view on the request's own path) from its own `routes.json`, then runs it under that view's middleware context. JS never sends a capability name or an input.
- **Default engine:** `quickjs-ng` (CGO, C amalgamation isolated in its own Go package `quickjs/clib` for ~2 s incremental Go builds).
- **Swappable backends:** `wazero` (QuickJS-WASM) or `v8go` can implement `Runtime` without touching any framework or app code.
- **Safety:** `ctx.Done()` triggers `JS_SetInterruptHandler` to halt runaway JS; errored or cancelled engines are discarded from the pool. Optional build-time `.qjsb` bytecode precompilation cuts cold start to ~10 ms.

### Registering Capabilities & Middlewares
```go
//go:embed all:dist
var dist embed.FS

app, err := gosolid.New(
    gosolid.WithDist(dist),                         // routes.json, ssr.js, client/
    gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")), // e.g. http://localhost:5173
    gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
    gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
)
if err != nil {
    log.Fatal(err)
}
defer app.Close()

// 1. Middleware (deterministic Go auth/RBAC/tenant, runs on SSR + /_data).
//    Routes opt in by name through `meta`: `meta: { auth: { session: "required" } }`
//    runs "auth" with that rule for the route and, on a layout, its whole group.
//    Middleware[R, S, C] returns two values. S (here *Session, with the token)
//    stays on the server: downstream Go loaders read it with auth.FromContext.
//    C (here AuthCtx) is all the client sees, as `props.context.<name>` down
//    the matched route group and in the /_data context frame, and the only
//    one `gosolid gen` types. Return gosolid.NoClient for C to send nothing.
var auth = gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, rule AuthRule) (*Session, AuthCtx, error) {
    // inspect r (cookies, Bearer token, mTLS, r.PathValue) and rule
    sess, err := sessions.Lookup(r)
    switch {
    case err == nil:
        return sess, AuthCtx{Viewer: sess.Viewer}, nil // let the request through
    case rule.Session == "required":
        // Wrapping is fine: the framework finds it with errors.As.
        return nil, AuthCtx{}, fmt.Errorf("session expired: %w", gosolid.Redirect("/login?next="+r.URL.Path))
    default:
        return nil, AuthCtx{}, gosolid.Status(http.StatusForbidden)
    }
})
app.Use("auth", auth)

// 2. Typed Go loader (Go reflects In/Out structs -> full TS types)
app.Handle("machine.get", gosolid.NewLoader(func(ctx context.Context, in MachineInput) (Machine, error) {
    sess, _ := auth.FromContext(ctx) // the *Session, set when the route's meta ran "auth"
    return store.GetMachine(ctx, sess.Viewer, in.ID)
}))
app.Handle("fleet.summary", gosolid.NewLoaderNoInput(func(ctx context.Context) (FleetSummary, error) {
    return store.FleetSummary(ctx)
}))

// 3. Generic protocol capability (wire-typed; TS layers richer types like GraphQL)
app.Handle("graphql", gosolid.NewCapability(func(ctx context.Context, in GQLInput) (json.RawMessage, error) {
    return gqlExec.Execute(ctx, in.Query, in.Variables)
}))

// 4. Optional multi-view resolver (for app-level peek routers)
app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest { ... })

// *App is an http.Handler: mount it on any standard Go server / mux
mux.Handle("/", app)
```

- **Registration:** `Handle` and `Use` panic on an invalid or duplicate name, like `http.ServeMux.Handle`. `Endpoint` (`*Loader`, `*Capability`) and `Interceptor` (`*Middleware`) are sealed interfaces, so only the `New*` constructors produce them.
- **Stopping a request:** a middleware returns `(c, nil)` to continue, or an error. `gosolid.Redirect(path)` (same-origin path only), `gosolid.ExternalRedirect(url)` (absolute `http`/`https`, no userinfo) and `gosolid.Status(code)` (4xx/5xx) return `*RedirectError` / `*StatusError`; an unsafe target or code yields an error wrapping `ErrBadRedirect` / `ErrBadStatus` instead, which fails the request. The framework re-checks hand-built `RedirectError`/`StatusError` values too. Any other error is a failure the client sees only as a safe error code.
- **Page status and headers from loaders:** a loader that returns `gosolid.Status(code)` (or `gosolid.ErrNotFound`, which `errors.Is` matches against any `Status(404)`) or a redirect during a cold render, before the runtime writes the shell's first byte, sets the page's response: a status stop answers that code with the rendered page, and a redirect answers 302 with no body. Solid holds the shell until every read outside `<Loading>` settles, so a loader the page reads outside one always lands in time; one inside `<Loading>` settles after the status is out and changes nothing. `gosolid.ResponseHeader(ctx)` collects headers such as `Cache-Control`, `Vary` or `Set-Cookie` from middlewares and loaders, safe to call from loaders running in parallel. They go out with the status, and on a middleware's redirect or status stop too. Writes after that, and to framing headers (`Content-Type`, `Content-Length`, `Location` and the like), are dropped. Outside a render it returns headers nothing reads, so tests need no setup. Neither applies to `/_data`, which sends no middleware or loader headers; a loader's `Status(404)` on `/_data` fails its key with `not_found`. `/_data` runs the middleware chain before it writes its status or a `match` frame, so a denied request gets one `redirect` or `status` frame and nothing that names the route.
- **Startup:** `New` returns `(*App, error)`. A bad option, an invalid `routes.json` or a runtime factory that fails makes it return an error, so a misconfigured server stops at startup instead of failing its first request. `app.Close()` closes the runtime the factory built.
- **Options:** `WithDist` (the `vite build` output, at the FS root or under `dist/`; ignored in dev), `WithDevProxy`, `WithRuntimeFactory` (called once with `ssr.js` in production, and with each new dev bundle in dev; never at startup in dev), `WithRuntime` (an engine the app doesn't own), `WithBuildID` (default: `"dev"` in dev, otherwise the first 12 hex digits of a SHA-256 over every file in the build), `WithLimits`, `WithRequestObserver`, `WithRequestLog`, and `WithLogger(LoggerConfig{Handler, SetDefault, DisableRequestLogs})`. In dev the logger writes through `NewDevHandler` on stderr, fanned out to `Handler` when set; in production it uses `Handler`, or `slog.Default()`'s handler. It logs errors the client never sees, such as a failed render, and the request log, which `WithLogger` turns on. `app.Logger()` returns it.

---

## 4. Codegen & Vite Build Pipeline

### Go → TypeScript (`gosolid gen`)
Generates **`.gosolid/capabilities.gen.d.ts`** from Go source without executing user code or requiring a running database/secrets — so fresh clones and CI can run `gosolid gen` before `oxlint` and `tsc`:
- **Static analysis (`go/types`):** `gosolid gen` inspects `gosolid.NewLoader[In, Out]`, `gosolid.NewCapability[In]`, and `gosolid.NewMiddleware[Rule, Server, Client]` registrations (only `Rule` and `Client` become TypeScript; `Server` never leaves Go, and a `NoClient` middleware gets a rule type alone) directly in the Go package named by `--dir` and `--pkg` (both default to `.`), writing `--out` (default `.gosolid/capabilities.gen.d.ts`, beside `routes.gen.d.ts`), preserving `json` tags and doc comments. Only rewrites the output file when content changes.
- **Ways to run:** standalone (`gosolid gen`), watch-only (`gosolid gen --watch`), automatically by `@lunarhue/gosolid-vite` before each Go rebuild in dev (`go.gen`), or as a pre-build hook in an existing Go watcher (`air`, `Makefile`, etc.). `gosolid gen` is the whole CLI apart from `version` and `help`, and it reads no config file. The reflection-based `go/codegen.Generate` API also remains available programmatically.
- **`ServerCapabilities`:** maps each loader/capability name to `{ input, output }`.
- **`ServerMiddleware`:** maps each middleware name (`auth`, `tenant`, `flags`, etc.) to its `rule` type and its **rule-narrowed `context` type** — e.g. `{ session: "required" }` narrows `props.context.auth.viewer` to non-null `Viewer` (guaranteed present on frame 0, never `Viewer | null | undefined`), while `{ session: "optional" }` types it as `Viewer | null`. Go declares this with `gosolid` struct tags: ``Session string `json:"session" gosolid:"enum=required|optional"` `` on the rule and ``Viewer *Viewer `json:"viewer" gosolid:"nonnull=session:required"` `` on the context. The entry then becomes a union with one `{ rule; context }` member per rule value, and `InferContext` picks the member whose rule matches the route's `meta`.
- **Output shape:** exported Go structs become named interfaces carrying their Go doc comments as JSDoc. `GosolidCapabilities` and `GosolidMiddleware` list the endpoints, and a `declare module "@lunarhue/gosolid"` block makes `ServerCapabilities` and `ServerMiddleware` extend them.

### Vite Plugin (`@lunarhue/gosolid-vite`)
Scans `src/routes/` with first-class **route groups** (`(authed)/`, `(auth)/`, `(peeks)/` — pathless directories that scope layouts, `meta`, and middleware context without adding URL segments) plus `layout.tsx`, `page.tsx`, `error.tsx`, `not-found.tsx`, `[param]`, and `[...splat]`:
1. **`.gosolid/routes.gen.d.ts`** — flat `RouteRegistry` interface (fast `tsc`, no recursive route-tree generics) powering `<Link>`, `href()`, and `navigate()`.
2. **`.gosolid/types/**/$types.d.ts`** — mapped via `tsconfig.json` `rootDirs` (SvelteKit pattern). Each route's generated `$types.d.ts` passes its ancestor layout/group chain into `InferContext`, which looks up each module's `meta` keys against `ServerMiddleware` (from `capabilities.gen.d.ts`) and merges their rule-narrowed context types:
   ```ts
   // .gosolid/types/(authed)/machines/[id]/$types.d.ts (auto-generated)
   import type { InferContext, InferData, InferSearch } from "@lunarhue/gosolid";
   import type * as AuthedLayout from "../../../../src/routes/(authed)/layout";
   import type * as Page from "../../../../src/routes/(authed)/machines/[id]/page";

   export type PageProps = {
     params: { id: string };
     search: InferSearch<typeof Page>;
     data: InferData<typeof Page>;
     context: InferContext<[typeof AuthedLayout, typeof Page]>;
   };
   ```
   - Routes inside `(authed)/` automatically get non-null `props.context.auth.viewer: Viewer`; routes inside `(unauthed)/` do not (accessing it is a compile error).
   - 100% capability-driven: adding any new Go middleware (`tenant`, `flags`, etc.) flows down its route group automatically with zero framework changes.
   - Route-group layouts can wrap `{props.children}` in standard Solid 2.0 contexts (e.g., `<ViewerContext value={() => props.context.auth.viewer}>`) so deeply nested client components read non-null data via `useViewer()` without prop drilling.
3. **`dist/routes.json`** — static route table, merged `meta` policies, and declared `data` capability descriptors consumed by Go.
4. **`dist/ssr.js`** (`generate: "ssr"`, `hydratable: true`) + **`dist/client/`** (`generate: "dom"`, `hydratable: true`, code-split per route).

---

## 5. TypeScript Authoring API (`@lunarhue/gosolid`)

### Route File (one `route` export)
```tsx
// src/routes/(authed)/machines/[id]/page.tsx
import { Show } from "solid-js";
import * as v from "valibot";
import { cap, defineRoute, param } from "@lunarhue/gosolid";
import { gql } from "@/lib/gql";
import { MachineQuery } from "@/gql/machine";
import type { PageProps } from "./$types";

export const route = defineRoute({
  meta: {
    peek: { surface: "peek" }, // AppMeta (TS-only module augmentation)
  },
  search: v.object({
    tab: v.optional(v.picklist(["overview", "metrics", "logs"]), "overview"),
  }),
  data: {
    summary: cap("machine.get", { id: param("id") }),
    detail: gql(MachineQuery, { id: param("id") }),
  },
  // data and search are typed from the keys above.
  head: ({ data, search }) => ({
    title: `${data.detail.data()?.hostname ?? "Machine"} (${search().tab})`,
  }),
});

export default function MachinePage(props: PageProps) {
  // Guaranteed non-null Viewer inherited from (authed)/layout.tsx's auth middleware (zero double-fetch!):
  const viewer = props.context.auth.viewer;
  const detail = props.data.detail;
  return (
    <Show
      when={detail.status() !== "error"}
      fallback={<ErrorBanner error={detail.error()!} onRetry={detail.retry} />}
    >
      <Show when={detail.data()} fallback={<MachineSkeleton />}>
        {(m) => <h1>{m().hostname} ({viewer.email}) — {props.search().tab}</h1>}
      </Show>
    </Show>
  );
}
```

### Navigation, Search & Client Capabilities
- **Typed `<Link>`, `href()`, `navigate()`:** keyed off `RouteRegistry`; required `params` enforced at compile time; `search` validated against the target route's `route.search` schema if it has one.
- **Component-local search params:** `useSearchParam("q", schema)` works anywhere inside a view without hoisting every filter to the route file.
- **Client capability hooks:**
  ```ts
  defineClientCapability("graphql", {
    hydrate(input, payload) { graphcache.seed(input.query, input.variables, payload); },
    subscribe(input) { return api.createQuery(input.query, input.variables); }, // optional override for SPA
  });
  ```

---

## 6. Composable Multi-View / Peek Support

Instead of hardcoding peeks into core:
- **Client:** `<RouterView name="page" history={pageHistory} skipLayout={...} />` renders a normal Solid subtree inside `<RouterProvider cache={sharedDataCache}>`.
  - Background page and stacked peek dialogs each mount a `<RouterView>` over split `?p=` history adapters.
  - **Standard Solid `useContext()` works everywhere** inside each view (no `createRouteValue` workaround needed).
  - Promoting a peek to a page is instant with zero refetch because both views share `sharedDataCache` (and GraphQL `graphcache` / `@live` SSE).
- **Go:** `app.ResolveViews(...)` parses `?p=` on cold loads and runs auth + data for both page and peek views in parallel.
- **Types:** App augments `declare module "@lunarhue/gosolid" { interface AppMeta { peek?: PeekMeta } }` purely in TypeScript.

---

## 7. Dev Server, HMR & Attached-Server Topologies

### Core Rule: Vite in Front in Dev, Go in Front in Production
In production the browser talks only to Go's port. In dev, with `gosolid({ go: { ... } })` in `vite.config.ts`, the browser opens Vite's port. Vite serves its own paths (`/@vite/`, `/@fs/`, `/@id/`, `/src/`, `/node_modules/`, `/_client/`, `/__gosolid/`) and proxies everything else to Go with the `Host` header kept, so cookies, `SameSite`, `/api/*`, `/graphql`, `/_data` and Go `Middleware` behave as they do on Go's port. The two path sets are disjoint, so requests can't loop.

Vite starts Go with `GOSOLID_DEV` set to its own address, which Go passes to `gosolid.WithDevProxy(...)`. Dev mode is compiled in only with `-tags gosolid_dev`, which the plugin passes to `go build`. A production build without the tag has no dev proxy, no `routes.json`/`ssr.js` fetcher and no `/@fs/` forwarder: `WithDevProxy("")` does nothing there, and any other value makes `gosolid.New` fail (GS818). With the tag, `New` rejects a dev server URL whose host isn't loopback (GS819), and the proxy drops `Cookie` and `Authorization` before forwarding to Vite.
- **Client HMR (~30–50 ms, zero Go restart):** Vite serves client modules and its HMR WebSocket directly.
- **SSR & route hot-reload (~50–100 ms, zero Go restart):** `@lunarhue/gosolid-vite` serves live `/__gosolid/routes.json` and `/__gosolid/ssr.js` (incrementally rebuilt with Rolldown) with an invalidation signal. `gosolid.App` swaps its in-memory `RouteManifest` and recycles its `quickjs-ng` pool (~15 ms), keeping dev/prod QuickJS parity without a Node-side loader RPC bridge.
- **Go hot-reload (~2 s via isolated `quickjs/clib`):** Vite rebuilds and restarts Go on `.go` changes. Once its listener is bound, the app calls `app.NotifyDevServerReady(ctx)`, which posts `POST <GOSOLID_DEV>/__gosolid/server-ready` once, so Vite broadcasts a `gosolid:server-restarted` HMR event to refresh active `/_data` loaders in open tabs, whatever restarted the Go binary.

`*App` also proxies Vite's client paths (`/@vite/client`, `/@fs/*`, `/src/*`, `/node_modules/.vite/*`) and HMR WebSocket itself, so opening Go's port in dev still works. That is the fallback for running Go without the plugin's `go` option; see topology 2 below.

### Configuration (`vite.config.ts`)
`vite.config.ts` is the only config file and `vite` is the only dev command. The `go` option of `gosolid({ ... })` tells the dev server how to build and run the Go server:

```ts
gosolid({
  go: {
    dir: ".",                 // Go module, relative to the Vite root (default ".")
    pkg: "./cmd/api",         // package to build, relative to dir (default ".")
    addr: "127.0.0.1:8080",   // where Go listens and Vite proxies (default "127.0.0.1:8080")
    args: ["--addr", "127.0.0.1:8080"],
    tags: ["sqlite"],         // more build tags; always built with gosolid_dev, and -tags in GOFLAGS are kept
    watch: ["templates/**/*.tmpl"], // more files that rebuild, besides every non-test .go file
    gen: true,                // gosolid gen before each build; { pkg, out } picks the package or file; a string runs that shell command; false skips it
    external: undefined,      // URL of a Go server you run yourself; GOSOLID_GO_SERVER overrides it
  },
});
```

Once Vite is listening, the plugin:
- runs `gosolid gen` (from the `PATH`, or `go run github.com/lunarhue/gosolid/go/cmd/gosolid gen`) into `.gosolid/capabilities.gen.d.ts`;
- builds the package with `-tags=gosolid_dev,<go.tags>` to `<dir>/.gosolid/tmp/server` and starts it with `GOSOLID_DEV=http://127.0.0.1:<Vite's bound port>` and `GOSOLID_LOG_FORMAT=json`, printing its log lines through Vite's logger;
- watches `**/*.go` under `dir` (not `*_test.go`, `.git`, `node_modules`, `.gosolid` or `dist`) plus `go.watch` with Vite's watcher, and on a change runs gen, builds, sends the old server SIGTERM (SIGKILL after 5 s) and starts the new one. A failed build is logged and the old server keeps running;
- stops the Go server when Vite closes or gets SIGINT or SIGTERM;
- proxies every path outside Vite's own (above) to `addr`, or to `external`.

Production builds don't use the `go` option: `gosolid gen && vite build && go build` makes the binary.

### Supported Dev Topologies
1. **Supervised (`vite` with `go` set):** Vite runs codegen, builds and restarts your Go binary on `*.go` edits (~2 s), and proxies app requests to it.
2. **Bring-your-own Go runner / debugger:** Set `go.external` or `GOSOLID_GO_SERVER=http://127.0.0.1:8080` and start your Go server yourself (`air`, `wgo`, `ws run`, Delve, etc.), built with `-tags gosolid_dev` and with `GOSOLID_DEV` pointing at Vite. Vite still proxies to it and runs codegen; it doesn't build or start Go. Without the `go` option at all, Go is in front and proxies Vite's paths, and you run `gosolid gen` from your watcher's pre-build hook or `gosolid gen --watch`.
3. **Remote upstream backend (e.g. local Go web server + remote lab VM / controller):** Keep shared GoSolid registration in a reusable package wired to a `Backend` interface. In dev, a lightweight `cmd/web-dev` entrypoint injects an HTTP-backed `RemoteBackend` (forwarding cookies/GraphQL to the lab VM) and reverse-proxies `/graphql` (`@live` SSE) + `/auth/*`; in production/ISO builds, `cmd/controller` injects `InProcessBackend` for direct in-process Go calls with zero network hop.

---

## 8. Security & DoS Isolation (Default-On Invariants)

GoSolid eliminates the root cause of React2Shell-class RCEs structurally (no client-controlled deserialization of arbitrary JS objects/references; Go owns all HTTP parsing, routing, and auth before QuickJS ever wakes up). Every remaining untrusted boundary enforces hard default-on limits (`gosolid.Limits` and `quickjs.Limits`):

1. **HTTP / Routing / Multi-View Boundary (`go/gosolid`):**
   - `MaxURLLength` (8 KB), `MaxQueryParams` (64), `MaxViewsPerRequest` (8, enforced *after* `ResolveViews` to stop `?p=` amplification).
   - Path & redirect hygiene: reject control chars, path traversal (`..` after unescaping), and scheme-relative open redirects (`//evil.com`) in `/_data?path=...` and `gosolid.Redirect`.
   - Default security headers: `X-Content-Type-Options: nosniff` on `/_data` and `/_client/*`; strict `application/x-ndjson; charset=utf-8` on `/_data`.
2. **`/_data` Wire & Capability Boundary (`go/gosolid`):**
   - **Zero client-chosen capabilities:** `/_data?path=...` matches strictly against static `routes.json` and runs *only* the capabilities declared for that route, with inputs bound only from matched route params / validated search params.
   - **Strict decoding:** `MaxBodyBytes` (1 MB via `http.MaxBytesReader`), `DisallowUnknownFields()`, max JSON nesting depth (32), trailing-token rejection.
   - **Deadlines & redaction:** `DataTimeout` (15 s) + `r.Context()` cancellation on client disconnect; real Go errors are logged server-side only and never sent in client error frames (`not_found`, `loader_failed`, `timeout`, `forbidden`).
   - **Pluggable `StreamCodec`:** V1 ships NDJSON by default (0 KB client decoder, zero Go deps, HTTP/1.1–3 compatible); framing sits behind a small internal `StreamCodec` interface so binary codecs can plug in later without changing routes, middleware, or capabilities.
3. **QuickJS SSR Sandbox (`go/engine/quickjs`):**
   - Hard C-level caps: `JS_SetMemoryLimit` (32 MB/engine), `JS_SetMaxStackSize` (2 MB/engine, enough for 64 nested layouts), `RenderTimeout` (5 s via `JS_SetInterruptHandler`), `MaxOutputBytes` (4 MB), `MaxTimersPerRender` (256), `MaxFetchesPerRender` (256).
   - Slow clients: `__hostWrite` queues chunks (bounded by `MaxOutputBytes`) for a writer goroutine that flushes each one under a per-write deadline (`RenderTimeout`), so an engine goes back to the pool when its JS finishes, however slowly the client reads.
   - Fail-fast backpressure: `PoolAcquireTimeout` (1 s) returns `503 Service Unavailable` (`Retry-After`) instead of queuing unbounded goroutines or starving `/healthz` and `/api/*`.
   - Go-resolved `__goFetch(view, key)`: JS names a view and a data key; Go picks the capability and input from `routes.json` for the route it matched and its middleware authorized, so a compromised render can't call another capability or change an input.
4. **Cross-Request Isolation & Hydration XSS:**
   - Freeze JS intrinsics (`Object.prototype`, `Array.prototype`, etc.) in the QuickJS prelude at boot.
   - Poison-on-error + post-reset heap watermark: any render that errors, times out, cancels, or exceeds the watermark destroys and replaces its `JSRuntime`. A failed write to the client is the exception: it happens after the JS is done with the engine.
   - Opt-in `quickjs.Config{FreshContextPerRequest: true}` gives every render a new engine loaded from precompiled `.qjsb` bytecode and destroys it afterward (one engine boot per render, zero shared JS state).
   - Escape `<`, `>`, `&`, `\u2028`, `\u2029` in all streamed `<script>` hydration payloads.

---

## 9. Production & Browser Guardrails (Built Into V1)

| Area | V1 Design |
|---|---|
| **Navigation guards (`guardLeave`)** | Owned `History` wrapper stamps monotonic `__idx` in `history.state`; `popstate` rolls back on reject (`history.go(prev - next)`), plus `beforeunload` for tab close. |
| **Version skew across deploys** | Go sends `X-Build-ID` on `/_data`. Mismatched `BuildID` or failed dynamic `import()` falls back to `window.location.assign(target)`. |
| **Dev-mode HMR** | `gosolid({ go: { ... } })`: the browser opens Vite's port, Vite proxies app requests to Go, and Go hot-reloads `/__gosolid/{routes.json,ssr.js}` from `GOSOLID_DEV` into QuickJS (~50 ms client HMR, zero Go restart). |
| **Rapid-click races** | Monotonic `navId` + `AbortController` per navigation; aborts previous `/_data` stream (cancelling Go goroutines) and drops stale chunks. |
| **Intent preloading** | `<Link preload="intent">` prefetches route chunk + short-TTL `/_data` on pointer-enter/focus. |
| **Scroll & focus** | Scroll positions keyed by history `__idx` (restored on Back/Forward, top/`#hash` on forward, untouched on peek open/close); `onNavigate` hook for focus announcements. |
| **`<head>` management** | `route.head` renders into `<head>` on SSR and patches `document.title` + managed `<meta>` on SPA & peek transitions. |
| **SSR security** | Escape `<`, `>`, `&`, `\u2028`, `\u2029` in all streamed `<script>` JSON; `__hostReset` between pooled renders; optional fresh-context-per-request mode. |

---

## 10. Spike Baseline

The design came out of a spike that passed `go test -race` and 36 headless Chromium checks. On that spike: a stripped Go binary of 8.47 MB, a warm SSR render of `/` in ~1.8 ms on one core, ~855 KB of JS heap per engine, ~2.2 s incremental Go rebuilds, and a 28.5 KB gzipped client bundle. These are spike figures, not measurements of the current framework.

---

## 11. Repo Structure & Toolchain (`github.com/lunarhue/gosolid`)

Mirrors `lunarhue/table` and `lunarhue/forms` on the TypeScript side, with all Go code and `go.mod` cleanly isolated under `go/` (100% symmetry with `packages/`, tagged `go/v0.1.0`).

```text
gosolid/
├── flake.nix                  # devShells.default (go 1.26, gcc, golangci-lint, bun, nodejs_24) + devShells.e2e (FHS Playwright)
├── package.json               # bun@1.4.2 workspaces + catalog (TS 7, Vite 8, Solid 2, oxlint, tsdown, vitest)
├── oxlint.config.ts           # oxlint + oxlint-tsgolint (typeAware, denyWarnings)
├── tsconfig.base.json         # TS 7 strict, verbatimModuleSyntax, noUncheckedIndexedAccess, exactOptionalPropertyTypes
├── tsdown.base.ts             # ESM-only unbundled build + tsc declarations
├── vitest.base.ts             # vitest 5 (unit + .test-d.ts + bench)
├── .changeset/                # @changesets/cli + pkg-pr-new for PR preview packages
│
├── go/
│   ├── go.mod                 # module github.com/lunarhue/gosolid/go (zero external deps in core; tags: go/v0.1.0)
│   ├── .golangci.yml          # golangci-lint v2
│   ├── cmd/gosolid/           # CLI (gosolid gen)
│   ├── gosolid/               # Core Go SDK (`import "github.com/lunarhue/gosolid/go/gosolid"`, zero CGO)
│   ├── codegen/               # Go -> capabilities.gen.d.ts reflector/emitter
│   └── engine/
│       └── quickjs/           # quickjs-ng Runtime + pool + event loop
│           └── clib/          # Isolated quickjs-ng C amalgamation (~2s incremental Go builds)
│
├── packages/
│   ├── router/                # @lunarhue/gosolid (ESM-only Solid 2.0 router)
│   ├── vite/                  # @lunarhue/gosolid-vite (Vite 8 plugin + route/typegen)
│   └── create-gosolid/        # @lunarhue/create-gosolid (app scaffolder)
│
├── contract/                  # Shared routes.json + /_data NDJSON fixtures tested by BOTH `go test` and `vitest`
├── examples/                  # Separate go.mod per example (basic, tailwind, peek-graphql)
├── e2e/                       # Playwright Chromium suite against real compiled Go binaries
└── scripts/                   # pack.ts, check-consumer-types.ts, docs-only.ts, check-changeset.ts
```

- **Quality gates:** `go test -race ./...`, `golangci-lint run`, `vitest run`, `oxlint`, `tsc`, `publint`, `attw`, `size-limit`, `check:consumer-types`, and `e2e`.

---

## 12. V1 Status

All four V1 milestones have landed: the Go SDK and `gosolid gen` codegen, the Vite plugin and route typegen, the client router (Standard Schema `search`, `guardLeave`, `<head>`, scroll restoration, preloading), and the reference adapters in `examples/peek-graphql`. What remains before 0.1 is API cleanup and the first release.
