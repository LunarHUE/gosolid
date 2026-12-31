# GoSolid — Architecture Specification

> A Solid 2.0 meta-framework centered around **Go as the single server binary**: streaming SSR, deterministic Go auth and data server functions, automatic Go → TypeScript typegen, and a composable SPA router — with **no second Node or Bun process** in production.

---

## 1. Core Principles & Non-Goals

### Principles
1. **One Go binary, zero extra daemons.** Deploying a Go backend alongside a Node/Bun SSR server doubles your operational surface: two runtimes to patch, two auth/session boundaries, double JSON serialization, and 100–300 MB of extra RAM just to concatenate HTML. In GoSolid, Go owns HTTP/TLS, routing, auth/RBAC, data execution, and static assets. Embedded `quickjs-ng` (CGO) runs *only* pure ES2023 Solid 2.0 JSX-to-HTML rendering — never Node I/O, database drivers, or auth logic.
2. **Streaming SSR on cold loads, SPA from then on.** Initial page loads stream real Solid 2.0 HTML and hydration data directly from Go so users get fast first paint and SEO with zero client refetch. Subsequent navigations stay client-side over Go's streaming `/_data` NDJSON endpoint — or a server function's own client cache and live transport (such as a GraphQL client, SSE, or WebSockets).
3. **Go owns *how*; TypeScript declares *what*.** Go registers pluggable **Server Functions** (data loaders and protocol adapters) and **Middlewares**; TypeScript routes declare metadata, search schemas, and data requirements using plain declarative exports. Static `go/types` codegen bridges the two with full compile-time type safety and zero runtime reflection.
4. **Required loaders by default, inline handling on request.** A failed loader puts `not-found.tsx` or the nearest `error.tsx` in the page's place and sets the status. A key wrapped in `optional()` keeps its failure on its own read instead. Every data handle exposes reactive `data()`, `status()`, `error()`, and `retry()`. Components can render co-located skeletons, stale-while-revalidate states, and inline retry banners without tearing down persistent layouts or duplicating shells. `<Errored>` remains available as an uncaught-exception crash net.
5. **Composable multi-view routing.** Opinionated UI patterns (split panes, slide-over detail drawers, intercepting modals) are *not* baked into the router core. Instead, core exposes `<RouterView>`, `<RouterProvider>`, and Go's `ResolveViews` hook so apps can compose multiple independent routed surfaces with parallel SSR, shared client caching, and standard Solid `useContext()`.

### Non-Goals
- **Server Actions / Mutations in `0.1.x`** — kept focused on reads, middleware, streaming SSR, hydration, and SPA navigation first; mutations sit cleanly behind standard Go HTTP handlers or your existing API until added in a later release.
- **V8-isolate edge platforms (Cloudflare Workers / Deno Deploy)** — GoSolid targets Linux binaries and containers (bare metal, VMs, Cloud Run, Fly.io, AWS Lambda).
- **Coupling to a specific database, ORM, or API protocol** — GraphQL, gRPC, SQL, and REST are thin userland server function adapters, not framework dependencies.

---

## 2. System Overview & Request Lifecycle

```mermaid
sequenceDiagram
    participant B as Browser
    participant G as Go HTTP + Buffer
    participant Q as quickjs-ng Pool
    participant L as Go Loaders

    Note over B,L: Cold Load (Streaming SSR)
    B->>G: GET /projects/p1
    Note over G: Match routes.json · Auth · Middleware[R, S, C]
    G->>Q: RenderRequest (pre-resolved routes)
    Q->>G: __hostWrite (HTML shell)
    G-->>B: Flush HTML shell immediately
    Q->>L: __goFetch(view, key)
    Note over L: Parallel goroutines under server-only ctx S
    L-->>Q: Settle JSON payload
    Q->>G: __hostWrite (HTML + hydration chunk)
    Note over Q: __hostDone → engine returns to pool immediately
    G-->>B: Copier goroutine flushes remaining chunks

    Note over B,L: Subsequent SPA Navigation (Skips QuickJS)
    B->>G: GET /_data?path=/projects/p2
    G->>L: Same middleware + parallel loaders
    L-->>G: Stream results
    G-->>B: NDJSON stream (+ X-Build-ID)
```

### Cold Load (Streaming SSR)
1. Request hits Go (`GET /projects/p1`).
2. Go resolves views via `ResolveViews` (default: a single `"page"` view) and matches each view against embedded `routes.json`.
3. Go executes the merged `meta` middleware chain (`root → layouts → page`) **natively in Go**. A middleware that stops the request ends it here, without waking QuickJS: a redirect is a `302`, and `Status(code)` answers that code with its status text as a `text/plain` body (`403` and `Forbidden`). No layout, `error.tsx` or status view renders. This holds for every view `ResolveViews` returned, so a stop from a drawer's middleware denies the whole page.
4. Go acquires a pooled `quickjs-ng` engine (refreshing its native stack top on every C entry via `JS_UpdateStackTop` with no `runtime.LockOSThread` held across pool waits) and calls Solid 2.0 `renderToStream` (`hydratable: true`):
   - **Chunk 0** (`<head>`, `<HydrationScript/>`, `<link rel="modulepreload">` tags, layout shell, inline pending states or fast-resolved data) is queued into Go's bounded non-blocking buffer via `__hostWrite` and flushed to the browser immediately by a writer goroutine.
   - When Solid requests data, JS calls `__goFetch(view, key)` and Go runs the matched loaders in parallel goroutines (zero waterfall). As each goroutine resolves, Go settles the corresponding JS Promise and Solid queues the HTML fragment and `$R[...]` hydration payload via `__hostWrite`.
   - As soon as JS finishes (`__hostDone`), the QuickJS engine returns to the pool immediately — even if the browser is reading slowly over the network.
5. Browser loads the hashed client entry under `/_client/assets/` (immutable, since the build lists it in `client/.vite/gosolid-assets.json` as named by its hash; Go revalidates files that aren't listed) plus the route's preloaded chunks, hydrates in place with **zero refetch**, and takes over as an SPA.

### SPA Navigation
1. User clicks `<Link>` (or calls `navigate()`).
2. Client router runs `beforeLeave` listeners, aborts any in-flight `/_data` request, updates `history.pushState` (with monotonic `__idx`), and opens `GET /_data?path=...` (unless a server function opts into its own client transport).
3. Go runs the **exact same `meta` middleware chain** and data server functions:
   - Auth failure returns a structured control frame (`{ "redirect": "/login?next=..." }` or `{ "status": 403 }`) before any route match metadata is sent. The client renders a status stop through the view's `status` component or `useViewStatus()`.
   - Otherwise, Go streams NDJSON lines (`{"key", "ok", "data"|"error"}`) as each goroutine finishes, cancelling all goroutines immediately if the client disconnects.
4. Client feeds each payload into the server function's `hydrate` hook (or route store) and renders inside the persistent layout shell without a full reload.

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
- **Go resolves SSR data:** `RenderRequest.Routes` carries the route ID and params Go matched for each view, and the runtime asks for data by `(view, key)`. Go looks up the server function and binds its input (`$param`, and `$search` from the request's query for the view on the request's own path) from its own `routes.json`, then runs it under that view's middleware context. JS never names a server function or supplies arbitrary inputs.
- **Default engine:** `quickjs-ng` (CGO, C amalgamation isolated in `go/engine/quickjs/clib` so normal Go edits rebuild in ~2 s).
- **Swappable backends:** Any JS runtime or out-of-process transport (such as a Unix-socket worker) can implement `Runtime` without changing framework or application code.
- **Out-of-process SSR (`go/runtime/ipc`):** A Go server built with `CGO_ENABLED=0` (FIPS, hardened images) renders through `ipc.Client`, a pure-Go `Runtime` that talks to a QuickJS worker process (`cmd/gosolid-ssr`, or your own `main` calling `runtime/ipc/worker.Run`) over a Unix socket. Frames are length-prefixed (`uint32` length, type, render sequence number) with a per-side size cap (16 MiB by default) checked before any allocation. One connection carries one render at a time: the worker streams `chunk` frames that the client writes and flushes as they arrive, and sends `fetch {view, key}` frames that the client answers by running the app's own `DataFunc`, so loaders, middleware context and telemetry never leave the app server. `done` or `error` ends the render. Errors keep their busy flag (503 with `Retry-After`) and their `context`/`ErrUnknownCall`/`ErrUndeclaredCall` sentinels. When the worker times out before the client (5 s and 10 s by default), `Render` returns an error matching `context.DeadlineExceeded`, but the contexts of loaders still running end with `context.Canceled`. When the client's own `RenderTimeout` passes first, they end with `context.DeadlineExceeded`. The client cancels by closing the connection, pools connections, and retries once on a new connection when one breaks before the worker answers. The worker listens on a socket path or on systemd socket-activated sockets (`LISTEN_FDS`), supports `FreshContextPerRequest`, and shuts down gracefully on `SIGTERM`.
- **Extensions (`quickjs.Config.Extensions`):** `quickjs.DefineExtension(name, fn)` packages Go host methods and JS prelude code. Methods are typed JSON (`quickjs.HandleSync`/`HandleAsync[In, Out]`) or raw bytes (`Ext.HandleSyncRaw`/`HandleAsyncRaw`), and live under `"<name>.<method>"`, so two extensions can both register `run`. Each `Ext.Prelude` runs after the built-in Web globals and before lockdown, wrapped as `(function (host) { ... })` with a `host` bound to its own extension (`callSync`, `call`, `callSyncRaw`, `callRaw`, `defineGlobal`). Handlers get the render's context, or one bounded by `RenderTimeout` at module scope. Invalid or duplicate extension and method names fail `quickjs.New`.
- **Crypto (`quickjs.Config.Crypto`):** `crypto.getRandomValues` and `crypto.randomUUID` read from a pluggable `quickjs.Crypto` (default `crypto/rand`), so snapshot tests can be deterministic. `crypto.subtle.digest` computes SHA-1/256/384/512 with the Go standard library, or with the `Crypto` value when it implements `quickjs.DigestCrypto` (for example to refuse SHA-1). Other `crypto.subtle` methods reject with `NotSupportedError` unless an extension prelude installs them; lockdown freezes `crypto` and `crypto.subtle` afterward.
- **URL hosts:** `new URL()` maps internationalized hosts as browsers do, with nontransitional UTS #46 and NFC, so `https://ｅxample。com` is `https://example.com` in both. The mapping runs in Go, with `golang.org/x/net/idna`. A host it rejects, or one with a non-ASCII label over 256 characters, throws a `TypeError`. An ASCII host is only lowercased. The tables are Unicode 17 when Go 1.27 or newer builds the app. Go 1.26 has Unicode 15 tables, so a host with a character added in Unicode 15.1 or later, or with U+1806, throws there though browsers accept it.
- **Clock (`quickjs.Config.Clock`):** a `quickjs.Clock` (or `quickjs.ClockFunc`) supplies the time behind `Date.now()`, `new Date()`, `Date()`, `performance.timeOrigin` (read once when the engine boots) and `performance.now()` (time since then, clamped at 0), so SSR snapshot tests can pin the time. Every other `Date` call, subclassing included, goes to the native `Date`, which shares its prototype with the wrapper. With no Clock, `Date` and `performance.now` stay native. Timers always run on real time.
- **Console context:** `console.*` calls during a render log through `quickjs.Config.Logger` with the render's `context.Context` (`context.Background()` at module scope), so an `slog.Handler` can correlate SSR output with the request, for example by trace ID. Loader-failure logs carry the same context.
- **Safety:** `ctx.Done()` triggers `JS_SetInterruptHandler` to halt runaway JS; errored or cancelled engines are discarded from the pool. Optional `.qjsb` bytecode precompilation (`quickjs.Compile`) avoids re-parsing `ssr.js` on startup or in fresh-context mode.

### Registering Server Functions & Middlewares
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
//    Middleware[R, S, C] returns two values:
//      - S (*Session, holding tokens/scopes) stays on the server; downstream Go
//        loaders read it with auth.FromContext(ctx).
//      - C (AuthCtx) is all the client sees, exposed as `props.context.<name>`
//        and typed by `gosolid gen`. Return gosolid.NoClient for C to send nothing.
var auth = gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, rule AuthRule) (*Session, AuthCtx, error) {
    sess, err := sessions.Lookup(r)
    switch {
    case err == nil:
        return sess, AuthCtx{Viewer: sess.Viewer}, nil
    case rule.Session == "required":
        // Wrapping is fine: the framework inspects errors with errors.As.
        return nil, AuthCtx{}, fmt.Errorf("session expired: %w", gosolid.Redirect("/login?next="+r.URL.Path))
    default:
        return nil, AuthCtx{}, gosolid.Status(http.StatusForbidden)
    }
})
app.Use("auth", auth)

// 2. Typed Go loader (static go/types analysis emits full TS input/output types)
app.Handle("project.get", gosolid.NewLoader(func(ctx context.Context, in ProjectInput) (Project, error) {
    sess, _ := auth.FromContext(ctx)
    return store.GetProject(ctx, sess.Viewer, in.ID)
}))
app.Handle("org.summary", gosolid.NewLoaderNoInput(func(ctx context.Context) (OrgSummary, error) {
    return store.OrgSummary(ctx)
}))

// 3. Raw loader for a protocol (wire-typed; TS layers richer types such as GraphQL)
app.Handle("graphql", gosolid.NewRawLoader(func(ctx context.Context, in GQLInput) (json.RawMessage, error) {
    return gqlExec.Execute(ctx, in.Query, in.Variables)
}))

// 4. Optional multi-view resolver (split panes, drawers, intercepting modals)
app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest { ... })

// *App is a standard http.Handler: mount it on any Go server or mux
mux.Handle("/", app)
```

- **Registration:** `Handle` and `Use` panic on an invalid or duplicate name, matching `http.ServeMux.Handle`. `Endpoint` (`*Func`) and `Interceptor` (`*Middleware`) are sealed interfaces so only the `New*` constructors produce them. `NewLoader`, `NewLoaderNoInput` and `NewRawLoader` are shorthands for `NewFunc`, which takes the kind as an option: `gosolid.NewFunc(fn, gosolid.WithKind(gosolid.KindRawLoader))`.
- **Stopping a request:** A middleware returns `(s, c, nil)` to continue, or an error to stop. `gosolid.Redirect(path)` (same-origin path only), `gosolid.ExternalRedirect(url)` (absolute `http`/`https`, no userinfo), and `gosolid.Status(code)` (4xx/5xx) return `*RedirectError` / `*StatusError`; an unsafe target or code wraps `ErrBadRedirect` / `ErrBadStatus` and fails the request. `/_data` redirect frames hold only same-origin paths, so on a client navigation `ExternalRedirect` from middleware is logged as `GS817` and sent as status 500, and from a loader it fails its key with `loader_failed`. Hand-built `RedirectError`/`StatusError` values are re-checked by the framework. Any other error is logged server-side and exposed to the client only as a safe error code.
- **The request a middleware sees:** On `/_data`, `r` is a clone whose `URL` and `RequestURI` hold the target page's path and query, so a login redirect's `next` is the same on a cold load and a client navigation. Other headers are the `/_data` request's own. Browsers send `Sec-Fetch-Dest: document` for a page load and `empty` for the router's `/_data` fetch. The header is advisory: other clients can forge it or leave it out, and browsers omit it on plain HTTP outside localhost.
- **Page status and headers from loaders:** A loader that returns `gosolid.Status(code)` (or `gosolid.ErrNotFound`, which matches `Status(404)` via `errors.Is`) or a redirect during a cold render — before the runtime writes the shell's first byte — sets the page's HTTP status or answers `302` with no body. The shell waits until reads outside `<Loading>` and reads in `route.head` settle, so their loader errors always land in time; other reads inside `<Loading>` settle after headers are sent. `gosolid.ResponseHeader(ctx)` safely collects headers (`Cache-Control`, `Vary`, `Set-Cookie`) from middlewares and parallel loaders and writes them with the response (dropping framing headers such as `Content-Type` and `Location`). `Add` keeps the values an `http.Handler` around the app already set, and `Set` replaces them. On `/_data`, middleware runs before writing any status or `match` frame, loader headers are not forwarded, `Status(404)` fails its key with `not_found`, and a same-origin redirect ends the stream with a `redirect` frame.
- **Loader failures:** A failed required key of the page view sets the status (404 for `ErrNotFound`, the code of a `Status`, else 500) and renders `not-found.tsx` or the nearest `error.tsx` inside the layouts above it. Until the shell is out, a failure starts the render over, and no loader runs twice. After it, the status is committed and the client shows the failure once it has hydrated. Keys marked `optional()` and keys of secondary views never change the status; a redirect from any of them does. Before `not-found.tsx` takes a route's place, Go runs the middlewares it has beyond the route's, once per view, and the page gets their values beside the route's as `props.context`. One that stops the request answers instead of the page.
- **`props.error` in `error.tsx`:** Typed `unknown`. A failed loader gives a `DataLoadError`, so narrow with `instanceof DataLoadError` before reading `code`. When a component throws while rendering, it is the thrown value in dev and on client navigations, and `Error("Internal Server Error")` on a production cold load, so the original message stays on the server.
- **Startup:** `New` returns `(*App, error)`. Invalid options, a malformed `routes.json`, or a failing runtime factory stops the server at startup rather than on its first request. `app.Close()` shuts down the owned runtime.
- **Trailing slashes:** `WithTrailingSlash(policy)` takes `TrailingSlashRedirect` (the default), `TrailingSlashAlways` or `TrailingSlashPreserve`; anything else fails `New` with `GS826`. Under every policy `Matcher` and the client's `matchRoutes` drop a trailing slash, so page requests, `/_data`, `app.Match` and client navigation all match `/machines/` to `/machines`. Under `redirect`, a direct `GET` or `HEAD` of a page path with one gets a 308 to the path without it, query kept. The slash stays when the route's own path ends in one (`/settings/`, or `/settings/{$}`) or nothing matches without it (`/docs/` for `/docs/{path...}`), and a path no route matches gets its 404 with no redirect. `/_client/`, `/_data`, proxied and rewritten requests are never redirected, and neither is `/x/` when a `WithRedirect` rule matches `/x`, so a rule that adds the slash can't loop: the page renders at `/x/`. The exemption applies whatever the rule's target is. With only `WithRedirect("/old", "/new", 302)`, `/old/` still serves the old page, or a 404 if no route matches. Register `/old` and `/old/` to redirect both.
  - `always` is the reverse: a page path without the slash gets a 308 to the path with it. `/settings` keeps its path when `/settings/` is another route, and `/docs` goes to `/docs/` for `/docs/{path...}` when nothing matches `/docs`. The same exemptions hold, so `/x` stays put when a `WithRedirect` rule matches `/x/`. `App.Match` gives `ParentPath` with the slash.
  - `preserve` never redirects and serves both spellings as asked.
  - The App passes the policy to the runtime as `RenderRequest.TrailingSlash`. `createServerEntry` applies it before the route modules load, and `<RouterProvider>` sends any policy but the default to the browser through Solid's hydration channel. `href()`, `<Link>`, `useNavigate()`, preloads, `/_data` redirect frames and paths pushed onto a history by hand then all use the canonical path, as `contract/trailing-slash.json` lists it for both sides. A navigation that stays on its path, such as a new query or hash, keeps the spelling it has, so a page served under a rewrite or a slash-adding rule stays where it is. The client doesn't know the Go rules. A `href()` call at module scope can run before the policy is known; Go or the router then corrects the path when it is followed.
  - The data cache keys on the path as shown, because middleware sees it. `redirect` and `always` have one spelling and so one entry per page. Under `preserve` each spelling has its own, and `revalidate(path)` reloads both.
- **Options:** `WithDist` (embedded `vite build` output, at FS root or under `dist/`; ignored in dev), `WithDevProxy`, `WithRuntimeFactory` (called once with `ssr.js` in production, and on each rebuild in dev), `WithRuntime` (externally managed runtime; wins over the factory except in dev, where a factory renders the live bundle and `WithRuntime` alone ignores page edits), `WithBuildID` (default `"dev"` in dev, otherwise first 12 hex digits of a SHA-256 over all build files), `WithLimits`, `WithRedirect`, `WithRewrite`, `WithProxy`, `WithTrailingSlash`, `WithCSPNonce`, `WithRequestObserver`, `WithRequestLog`, and `WithLogger(LoggerConfig{Handler, SetDefault, DisableRequestLogs})`.
- **Redirects, rewrites and proxies:** `WithRedirect(from, to, status)`, `WithRewrite(from, to)` and `WithProxy(prefix, target, ProxyConfig{...})` keep edge routing in the Go binary, so dev and production share one definition. `from` patterns use route syntax (`/docs`, `/old-blog/{slug}`, `/legacy/{path...}`), and `to` reuses the wildcards as `{name}` or `{name...}`, inserted as they were escaped in the request. When any rule is set, `ServeHTTP` handles a request in this order:
  1. `/__gosolid/` 404 and, in dev, Vite's own paths.
  2. `ValidatePath` on the request path; an unsafe one gets 400 (`GS901`). An unclean path (`//`, `/./`) skips the rules and gets the mux's redirect to its clean form, whose request the rules then see.
  3. The first matching `WithRedirect`, in registration order. Allowed statuses are 301, 302, 303, 307 and 308. The request query carries over unless `to` sets its own parameters (which replace the request's of the same name) or ends in a bare `?`. Each built `Location` is re-checked: a same-origin target must still pass `ValidatePath` and the `Redirect` rules, and an absolute one must keep its scheme and host, or the request gets 400 (`GS902`).
  4. The first matching `WithProxy`, in registration order. The prefix matches at segment boundaries (`/api` covers `/api` and `/api/x`, never `/apiv2`). The proxy is a stdlib `httputil.ReverseProxy` with `Rewrite`: `SetURL(target)` (target base path joined, queries combined, `Host` set to the target's), `SetXForwarded()` (client-sent `X-Forwarded-*` dropped), optional `StripPrefix` (a request for exactly the prefix gets the target's path with no slash added), then `ModifyRequest`. `Transport`, `ErrorHandler` (default: log, set `RequestEvent.Err` and answer 502) and `FlushInterval` pass through. App middleware and loaders never see proxied requests.
  5. The first matching `WithRewrite`, once. The App serves a shallow copy of the request whose URL holds the new path (re-checked with `ValidatePath`) and query, so static files and SSR see the rewritten path while the browser keeps its URL. The client router matches `location.pathname`, so a page rendered under a rewrite hydrates as the browser path's route, with that URL's params and query, and asks `/_data` for that path when the cache key differs. A page rewrite is therefore safe only when both URLs match one route and its page, layouts, loaders and middleware give the same result for both. On hydration `<Link>` replaces the server's `href`, `aria-current`, `data-active` and active classes where the browser's URL gives others.
  6. `/_client/`, `/_data`, root static files and SSR, as without rules. Neither `/_client/` nor the site root serves a path with a segment that starts with a dot, so `public/.well-known/` is a 404. A `WithRewrite` from the `/.well-known/` path to a file with a plain name serves it.

  Redirect and rewrite rules match `/_data` and `/_client/...` only when their pattern starts with that path, and a proxy only when its prefix is that path, so a catch-all rule never takes the App's data stream or assets. Client navigations therefore skip the rules: `<Link>` and `navigate()` match the route table in the browser and ask `/_data` for the path as written. Invalid rules fail `New` with `GS823` (redirect), `GS824` (rewrite) or `GS825` (proxy).

---

## 4. Codegen & Vite Build Pipeline

### Go → TypeScript (`gosolid gen`)
GoSolid generates **`.gosolid/server.d.ts`** directly from Go source using `go/types` — without running user code, starting a server, or connecting to a database. That means fresh clones and CI pipelines can run `gosolid gen` right before linting and typechecking:
- **Static analysis:** Inspects `*gosolid.Func[In, Out]` registrations (from `NewFunc`, `NewLoader`, `NewLoaderNoInput` or `NewRawLoader`) and `gosolid.NewMiddleware[Rule, Server, Client]` registrations in the Go package named by `--dir` and `--pkg` (both default to `.`), writing `--out` (default `.gosolid/server.d.ts`, beside `routes.gen.d.ts`). Only `Rule` and `Client` become TypeScript; `Server` never leaves Go, and a `NoClient` middleware emits only its rule type. Preserves `json` tags and Go doc comments as JSDoc, and only rewrites the file when content changes.
- **Ways to run:** Standalone (`gosolid gen`), watch mode (`gosolid gen --watch`), automatically via `@lunarhue/gosolid-vite` before each Go rebuild in dev (`go.gen`), or as a pre-build hook in an existing Go watcher (`air`, `Makefile`, etc.). The programmatic `go/codegen.Generate` API is also available.
- **What `gosolid gen --watch` watches:** Every `.go` file under `--dir` except `*_test.go`. It skips folders named `.git`, `node_modules`, `.gosolid` or `dist` at any depth, even when the package imports Go code from them, and doesn't follow symlinks. `--dir` itself may have one of those names. One-shot `gosolid gen` still reads packages in skipped folders, so an edit there shows up at the next regeneration. The Vite plugin's watcher follows `go list -deps` instead and does watch such packages.
- **`ServerCalls`:** Maps each server function name to `{ kind, input, output }`, where `kind` is `"loader"` or `"raw_loader"`.
- **Nil slices and maps:** `encoding/json` writes them as `null`, so `[]T` becomes `T[] | null` and `map[string]T` becomes `Record<string, T> | null`. `omitempty` and `omitzero` make the field optional as well. `omitempty` leaves out nil and empty slices, and `omitzero` leaves out only nil ones. Components read them with `value ?? []`.
- **String unions:** `gosolid:"enum=open|closed"` on a string field emits `"open" | "closed"`, on loader inputs and outputs as well as middleware rules. Without it a named string type is `string`. The tag changes only the types, and Go doesn't check values against it. On `[]Status` or `*Status`, `gosolid gen` fails with `gosolid enum applies only to string fields`.
- **`ServerMiddleware`:** Maps each middleware name (`auth`, `tenant`, `flags`, etc.) to its `rule` type and its **rule-narrowed `context` type**. For example, `{ session: "required" }` narrows `props.context.auth.viewer` to non-null `Viewer` (guaranteed present on frame 0), while `{ session: "optional" }` types it as `Viewer | null`. Go declares this with `gosolid` struct tags:
  - ``Session string `json:"session" gosolid:"enum=required|optional"` `` on the rule struct
  - ``Viewer *Viewer `json:"viewer" gosolid:"nonnull=session:required"` `` on the client context struct
  - `gosolid gen` emits a union of `{ rule; context }` members, and `InferContext` picks the member matching the route's `meta`.

### Vite Plugin (`@lunarhue/gosolid-vite`)
Scans `src/routes/` with first-class **route groups** (`(authed)/`, `(public)/`, `(marketing)/` — pathless directories that scope layouts, `meta`, and middleware context without adding URL segments) plus `layout.tsx`, `page.tsx`, `error.tsx`, `not-found.tsx`, `[param]`, and `[...splat]`:
1. **`.gosolid/routes.gen.d.ts`** — flat `RouteRegistry` interface (fast `tsc`, no recursive route-tree generics) powering `<Link>`, `href()`, and `navigate()`. Each entry also carries the literal type of its merged `meta`, which `RouteMeta<R>` reads, and the `RouteContract` type its page exports, if any, which `RouteContract<R>` reads.
2. **`.gosolid/types/**/$types.d.ts`** — mapped via `tsconfig.json` `rootDirs` (the SvelteKit `$types` pattern). Each route's generated `$types.d.ts` passes its ancestor layout/group chain into `InferContext`, merging the rule-narrowed context types from `ServerMiddleware`:
   ```ts
   // .gosolid/types/(authed)/projects/[id]/$types.d.ts (auto-generated)
   import type { InferContext, InferData, InferSearch } from "@lunarhue/gosolid";
   import type * as AuthedLayout from "../../../../src/routes/(authed)/layout";
   import type * as Page from "../../../../src/routes/(authed)/projects/[id]/page";

   export type PageProps = {
     params: { id: string };
     search: InferSearch<typeof Page>;
     data: InferData<typeof Page>;
     context: InferContext<[typeof AuthedLayout, typeof Page]>;
   };
   ```
   - Routes inside `(authed)/` automatically receive non-null `props.context.auth.viewer: Viewer`; routes outside `(authed)/` get a compile error if they try to read it.
   - Completely middleware-agnostic: adding any custom Go middleware (`tenant`, `flags`, `org`, etc.) flows down its route group automatically with zero framework changes.
   - Layouts can wrap `{props.children}` in standard Solid 2.0 contexts (e.g., `<ViewerContext value={() => props.context.auth.viewer}>`) so deeply nested components read typed server context without prop drilling.
3. **`dist/routes.json`** — static route table, merged `meta` policies, and declared `data` server function descriptors consumed by Go.
4. **`dist/ssr.js`** (`generate: "ssr"`, `hydratable: true`) + **`dist/client/`** (`generate: "dom"`, `hydratable: true`, code-split per route).

The root `src/routes/layout.tsx` is the app shell, and the plugin generates both entries from it. Its default export renders once above the page view and any `<RouterView>` it holds, and stays mounted across navigations. Its optional `export function Document(props: DocumentProps)` renders `<html>`, `<head>` and `<body>` around `<div id="app">` on the server, outside hydration; the plugin strips it from the client bundle. Without it the server renders a default document. The browser hydrates `#app` only, unless the plugin's `unsafeHydrateDocument: true` asks it to hydrate the whole `document`, with the root layout rendering `<html>` itself.

---

## 5. TypeScript Authoring API (`@lunarhue/gosolid`)

### Route File (one `route` export)
```tsx
// src/routes/(authed)/projects/[id]/page.tsx
import { Show } from "solid-js";
import * as v from "valibot";
import { call, defineRoute, optional, param } from "@lunarhue/gosolid";
import { gql } from "@/lib/gql";
import { ProjectQuery } from "@/gql/project";
import type { PageProps } from "./$types";

export const route = defineRoute({
  meta: {
    // Optional app-defined metadata (typed via AppMeta module augmentation)
    surface: "detail",
  },
  search: v.object({
    tab: v.optional(v.picklist(["overview", "activity", "settings"]), "overview"),
  }),
  data: {
    summary: call("project.get", { id: param("id") }),
    // The page shows its own banner when this one fails.
    detail: optional(gql(ProjectQuery, { id: param("id") })),
  },
  // data and search are inferred from the declarations above.
  head: ({ data, search }) => ({
    title: `${data.detail.data()?.name ?? "Project"} (${search().tab})`,
  }),
});

export default function ProjectPage(props: PageProps) {
  // Non-null Viewer inherited from (authed)/layout.tsx's auth middleware:
  const viewer = props.context.auth.viewer;
  const detail = props.data.detail;
  return (
    <Show
      when={detail.status() !== "error"}
      fallback={<ErrorBanner error={detail.error()!} onRetry={detail.retry} />}
    >
      <Show when={detail.data()} fallback={<ProjectSkeleton />}>
        {(p) => <h1>{p().name} ({viewer.email}) — {props.search().tab}</h1>}
      </Show>
    </Show>
  );
}
```

### Navigation, Search & Call Hooks
- **Typed `<Link>`, `href()`, `navigate()`:** Keyed off `RouteRegistry`; required `params` are enforced at compile time, and `search` is checked against the target route's `route.search` Standard Schema when present.
- **Component-local search params:** `useSearchParam("q", schema)` lets any component read and update a query parameter without hoisting every local filter to the route file.
- **Call hooks:** Apps that use a normalized client cache or live subscription transport (GraphQL, WebSockets, SSE) can hook into hydration and SPA updates per server function name:
  ```ts
  defineCallHooks("graphql", {
    hydrate(input, payload) { clientCache.seed(input.query, input.variables, payload); },
    subscribe(input) { return clientCache.createQuery(input.query, input.variables); }, // optional, browser only
  });
  ```
- **Read adapters:** `call(name, input, adapter)` sets the interface one declaration gives its page, layout and `head`: `CallRef<Name, Read>` carries `Read` through `defineRoute` into `InferData`. Without an adapter `Read` is `DataRead<Output>`.
  - The adapter is `(read, input) => Read`. `read` is the router's `DataRead` of the key and `input` the bound input. It runs on the server and in the browser.
  - It sits on the descriptor under a symbol, so `routes.json` and the `/_data` contract don't change.
  - GoSolid seeds `read`, moves it to the new data on each navigation or revalidation, and disposes the adapter's owner when the view stops showing the call (key, adapter, server function and resolved input).
  - The app owns its cache, stream sharing, freshness and held data. Core knows nothing of GraphQL.

---

## 6. Composable Multi-View Routing

Many applications need more than one routed surface on screen at the same time — for example, a split-pane master/detail workspace, a slide-over detail drawer, or URL-backed intercepting modals that can be bookmarked, SSR'd, and promoted to a full page.

Rather than baking opinionated modal or drawer UI into the router core, GoSolid exposes composable multi-view primitives:
- **Client (`<RouterProvider>` + `<RouterView>`):** Mount any number of `<RouterView name="..." history={...} skipLayout={...} />` instances inside a shared `<RouterProvider cache={sharedDataCache}>`.
  - Each view can run over its own history adapter (for example, main pathname history for the primary page and query-parameter history such as `?drawer=/projects/p1` for an overlay).
  - Every `<RouterView>` renders as a normal Solid subtree inside `<RouterProvider>`, so standard Solid `useContext()` works everywhere inside each view.
  - Because views share `sharedDataCache` (and any client caches fed by call hooks), promoting a drawer or modal to a full page is instant with zero refetch.
- **Go (`app.ResolveViews`):** On cold loads, `ResolveViews(r)` inspects the incoming request and returns the list of `ViewRequest` targets to match. Go runs middleware and data loaders for all views in parallel and passes all matched views into a single SSR pass. A view beside the page on a path `ResolveViews` left out, or in an app without one, renders its `fallback` and mounts once `/_data` sends its middleware context, so it never sees the page's. Each rendered view records its route id through the hydration channel, and `hydrateApp` loads those routes' modules before hydrating, whatever history the view follows.
- **Go (`app.Match`):** A resolver can look up any path with `app.Match(path)`, which returns the matched route (ID and pattern), unescaped `Params`, merged `Meta` and `ParentPath`: the nearest path above it that another route matches, with escaped param values kept (`/projects/a%20b` for `/projects/a%20b/edit`). That lets an app decide views from route metadata without a second route table in Go. For example, a bare visit to a route whose meta marks it as an overlay can render its parent as the `"page"` view and the route itself as an `"overlay"` view. Match reads the same routes as page requests: `routes.json` in production, and in dev the manifest the App refreshes from Vite before it calls the resolver. Core gives meta keys no meaning here; the app's resolver does.
- **Types (`AppMeta`):** Apps can attach arbitrary route-level metadata purely in TypeScript via module augmentation:
  ```ts
  declare module "@lunarhue/gosolid" {
    interface AppMeta {
      surface?: "page" | "drawer";
    }
  }
  ```

See [examples/peek-graphql](../examples/peek-graphql/README.md) for a complete reference implementation of stacked URL-backed drawers over a shared GraphQL cache.

---

## 7. Dev Server, HMR & Deployment Topologies

### Core Rule: Vite in Front in Dev, Go in Front in Production
In production, the browser talks only to Go. In dev, with `gosolid({ go: { ... } })` in `vite.config.ts`, the browser opens Vite's port. Vite serves its own internal paths (`/@vite/`, `/@fs/`, `/@id/`, `/src/`, `/node_modules/`, `/_client/`, `/__gosolid/`, `/__open-in-editor`) and any other file under its root that the app imports (`/lib/helper.ts`, `/routes/page.tsx` with `routesDir: "routes"`), and proxies everything else to Go with the original `Host` header. If a Go endpoint shares an imported file's exact path, Vite can answer a fetch for that URL with the file in dev. Keep API paths separate from imported files. Go asks Vite (`GET /__gosolid/serves`) before it forwards an imported file or `/__open-in-editor`, so requests cannot loop, even with an older plugin that sends `/__open-in-editor` to Go. Files in `public/` go through Go as well, so redirects, proxies, rewrites and routes without params come before them as in production. When Go would serve a root static file, it asks Vite for it (`GET /__gosolid/public/<path>`).

Vite launches Go with `GOSOLID_DEV` set to its own address, which Go passes to `gosolid.WithDevProxy(...)`. Dev-mode proxy code is compiled in **only** with `-tags gosolid_dev` (which the Vite plugin passes automatically). A standard production `go build` physically compiles out the dev proxy, remote `routes.json`/`ssr.js` fetcher, and `/@fs/` forwarder: `WithDevProxy("")` is a no-op, and any non-empty value fails `gosolid.New` (`GS818`). With `-tags gosolid_dev`, `New` rejects any non-loopback dev URL (`GS819`), and the proxy strips `Cookie` and `Authorization` before forwarding to Vite.

- **Client HMR (~30–50 ms, zero Go restart):** Vite serves client modules and its HMR WebSocket directly.
- **SSR & route hot-reload (~50–100 ms, zero Go restart):** `@lunarhue/gosolid-vite` serves live `/__gosolid/routes.json` and on-demand per-route `/__gosolid/ssr.js` with an invalidation signal. `gosolid.App` swaps its in-memory `RouteManifest` and recycles its `quickjs-ng` pool (~15 ms), maintaining full dev/prod QuickJS parity without a Node-side loader RPC bridge.
- **Go hot-reload (~2 s via isolated `quickjs/clib`):** Vite rebuilds and restarts Go on `.go` edits. Once its listener is bound, the server calls `app.NotifyDevServerReady(ctx)`, posting `POST <GOSOLID_DEV>/__gosolid/server-ready` so Vite broadcasts a `gosolid:server-restarted` HMR event to refresh active `/_data` loaders in open browser tabs — regardless of what restarted the Go binary.

`*App` also proxies Vite's client paths and HMR WebSocket itself, so opening Go's port directly in dev still works when running without Vite's `go` option.

### Configuration (`vite.config.ts`)
`vite.config.ts` is the only config file and `vite` is the only dev command. The `go` option tells the plugin how to build and supervise your Go server:

```ts
gosolid({
  go: {
    dir: ".",                       // Go module directory, relative to Vite root (default ".")
    pkg: "./cmd/api",               // Go package to build, relative to dir (default ".")
    addr: "127.0.0.1:8080",         // where Go listens and Vite proxies (default "127.0.0.1:8080")
    args: ["--addr", "127.0.0.1:8080"],
    tags: ["sqlite"],               // extra build tags for the server and gosolid gen; the server also gets gosolid_dev, and GOFLAGS -tags are preserved
    watch: ["templates/**/*.tmpl"], // extra files that trigger a Go rebuild
    gen: true,                      // run gosolid gen before each build ({ pkg, out }, shell command string, or false)
    external: undefined,            // URL of a Go server you manage yourself (GOSOLID_GO_SERVER overrides)
  },
});
```

Once Vite is listening, the plugin:
- runs `gosolid gen` (from `PATH`, or via `go run github.com/lunarhue/gosolid/go/cmd/gosolid gen`) into `.gosolid/server.d.ts`, adding `go.tags` to the `-tags` in `GOFLAGS`, which it reads once with `go env` so flags saved by `go env -w` count;
- builds the Go package with `-tags=gosolid_dev,<GOFLAGS tags>,<go.tags>` to `<dir>/.gosolid/tmp/server` and starts it with `GOSOLID_DEV=http://127.0.0.1:<port>` and `GOSOLID_LOG_FORMAT=json`;
- watches the `.go` files (excluding `*_test.go`) of the local packages `go list -deps` reports for `pkg` and `gen.pkg`, each package folder non-recursively and even when it is named `dist`, plus their `//go:embed` files (skipping those under `.git`, `node_modules`, `.gosolid` or `dist` in `dir`), `go.mod`, `go.sum`, `go.work` and `go.watch` (skipping `.gitignore`d folders and never following symlinks), refreshing that list after every rebuild, re-running codegen and cleanly restarting the Go process on changes (keeping the old server alive if a build fails);
- stops the Go server when Vite exits or receives `SIGINT`/`SIGTERM`;
- records the running server in `<dir>/.gosolid/tmp/server.pid` (`{"pid":123,"binary":"/abs/<dir>/.gosolid/tmp/server"}`, Unix only) and, before its first build, stops a server an earlier run left there, after checking the PID still runs that binary (`/proc/<pid>/exe` on Linux, `ps` elsewhere). `gosolid stop [--dir] [--timeout]` does the same from the command line;
- proxies all non-Vite paths to `addr` (or `external`), answering 502 when Go sends no headers for 30 seconds, leaving a started response open however long it is quiet, and cutting the client off when Go cuts a response off.

Production builds do not use the `go` option: `gosolid gen && vite build && go build` produces the single deployable binary.

### Supported Topologies
1. **Supervised (`vite` with `go` set):** Vite runs codegen, rebuilds and restarts your Go binary on `*.go` edits (~2 s), and proxies app requests to it.
2. **Bring-your-own Go runner or debugger:** Set `go.external` or `GOSOLID_GO_SERVER=http://127.0.0.1:8080` and run Go with your own tool (`air`, `wgo`, Delve, IDE debugger, etc.) built with `-tags gosolid_dev` and `GOSOLID_DEV` pointing at Vite. Vite still proxies and runs codegen without building or spawning Go. Without the `go` option at all, Go sits in front and proxies Vite's paths while you run `gosolid gen --watch` or a pre-build hook.
3. **Split dev vs. production backend:** Wire your GoSolid handlers against a small Go `Backend` interface. In local development, inject an HTTP-backed `RemoteBackend` pointing at a staging or remote API server (so you can develop the UI without running the full backend stack locally); in production, inject an `InProcessBackend` for direct in-process Go calls with zero network hop.
4. **Separate API service (`split-api`):** `gosolid.WithProxy("/api", "http://127.0.0.1:8081", gosolid.ProxyConfig{StripPrefix: true})` forwards `/api/*` from the GoSolid binary to the API server in dev and production alike, so neither Vite nor a front proxy needs its own copy of the rule.
5. **Out-of-process SSR for `CGO_ENABLED=0` builds:** The app server, built without cgo, uses `gosolid.WithRuntime(ipcClient)` from `go/runtime/ipc`. A separate `gosolid-ssr -bundle dist/ssr.js -socket /run/app/ssr.sock` process, built with cgo, runs the QuickJS pool. Run it under systemd socket activation to keep the socket open across worker restarts. In dev, `WithRuntime(ipcClient)` alone keeps rendering the worker's static bundle, so page edits don't reach the server HTML. Add `WithRuntimeFactory(quickjs.Factory(...))` in a file built with `//go:build gosolid_dev`: with a dev proxy the App renders the dev server's live bundle through the factory, and without one `WithRuntime` wins. The dev build then needs cgo, and the production build stays free of it.

---

## 8. Security & DoS Isolation (Default-On Invariants)

GoSolid eliminates the root cause of server-side JS deserialization RCEs structurally: Go owns all HTTP parsing, routing, and auth before QuickJS ever wakes up, and JS never deserializes untrusted wire protocols or invokes arbitrary server functions. Every untrusted boundary enforces hard default-on limits (`gosolid.Limits` and `quickjs.Limits`):

1. **HTTP / Routing / Multi-View Boundary (`go/gosolid`):**
   - `MaxURLLength` (8 KB), `MaxQueryParams` (64), `MaxViewsPerRequest` (8, enforced *after* `ResolveViews` to prevent multi-view query amplification).
   - Path & redirect hygiene: rejects control chars, path traversal (`..` after unescaping), and scheme-relative open redirects (`//evil.com`) in `/_data?path=...`, `gosolid.Redirect`, and every `Location` a `WithRedirect` rule builds from request values (an escaped `%2F%2Fevil.com` in a wildcard included). Rewritten paths pass the same `ValidatePath` check.
   - Default security headers: `X-Content-Type-Options: nosniff` on `/_data` and `/_client/*`; strict `application/x-ndjson; charset=utf-8` on `/_data`.
2. **`/_data` Wire & Server Function Boundary (`go/gosolid`):**
   - **Zero client-chosen server functions:** `/_data?path=...` matches strictly against static `routes.json` and runs *only* the server functions declared for that route, with inputs bound solely from matched route params or validated search params.
   - **Strict decoding:** `MaxBodyBytes` (1 MB via `http.MaxBytesReader`), `DisallowUnknownFields()`, max JSON nesting depth (32), and trailing-token rejection.
   - **Deadlines & redaction:** `DataTimeout` (15 s) plus `r.Context()` cancellation on client disconnect. `DataTimeout` covers `/_data` only. Loaders on a cold load run under `RenderTimeout` instead: `quickjs.Limits.RenderTimeout` or `gosolid-ssr -render-timeout` (5 s), plus `ipc.ClientConfig.RenderTimeout` (10 s) when rendering out of process. With the defaults a 6 s loader succeeds on `/_data` and fails a cold load. For one deadline on both, use `context.WithTimeout` inside the loader. Internal Go errors are logged server-side only and never leaked in client error frames (`not_found`, `loader_failed`, `timeout`, `forbidden`).
   - **Pluggable `StreamCodec`:** Ships NDJSON by default (0 KB client decoder, zero Go deps, HTTP/1.1–3 compatible) behind an internal `StreamCodec` interface.
3. **QuickJS SSR Sandbox (`go/engine/quickjs`):**
   - Hard C-level caps: `JS_SetMemoryLimit` (32 MB/engine), `JS_SetMaxStackSize` (2 MB/engine, clamped per OS thread via `pthread_getattr_np` minus a 64 KiB reserve so deep recursion throws `RangeError` instead of crashing under `ulimit -s unlimited` or small thread stacks), `RenderTimeout` (5 s via `JS_SetInterruptHandler`, cold SSR loaders included), `MaxOutputBytes` (4 MB), `MaxTimersPerRender` (256), `MaxFetchesPerRender` (256), `MaxHostCallsPerRender` (256 extension calls) and `MaxHostCallBytes` (1 MiB per extension call argument or result).
   - **Compile headroom:** `quickjs.Compile` and `quickjs.New` parse `ssr.js` into bytecode in a throwaway engine capped at the larger of 256 MB and `MemoryLimitBytes`, then free it. Parsing a large unminified dev bundle takes several times the memory of the bytecode it emits, and the bundle is the app's own build output, so the per-engine cap applies only once the bytecode runs.
   - **Slow-client isolation:** `__hostWrite` queues chunks into a bounded non-blocking buffer drained by a copier goroutine under a rolling per-write deadline (`RenderTimeout`), so a stalled client never pins a QuickJS engine in the pool.
   - **Fail-fast backpressure:** `PoolAcquireTimeout` (1 s) returns `503 Service Unavailable` (`Retry-After`) instead of queuing unbounded goroutines or starving `/healthz` and `/api/*`.
   - **Go-resolved `__goFetch(view, key)`:** JS names only a view index and data key; Go resolves the server function and input from `routes.json` under that view's middleware context, so a compromised render cannot call another server function or forge inputs.
4. **Cross-Request Isolation & Hydration XSS:**
   - Locked host globals, locked pure-computation Web Platform globals (`URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `crypto.getRandomValues`/`randomUUID`/`subtle.digest`, `atob`/`btoa`, `DOMException`, `Event`/`CustomEvent`/`EventTarget`, `AbortController`/`AbortSignal`, `structuredClone`, `performance`, `Date`, `queueMicrotask`, `WeakRef`, `FinalizationRegistry`, `setInterval`/`clearInterval`, `reportError`), and frozen prototypes (`Object.prototype`, `Array.prototype`, `Date.prototype`, etc., plus all added Web classes, and the `Date` constructor) in the QuickJS prelude at boot. Network/I/O globals (`fetch`, `Request`, `Response`, Streams) and browser/DOM globals (`window`, `document`, `navigator`, `self`, etc.) remain strictly undefined.
   - `AbortSignal` follows the DOM standard's order: an abort marks every `AbortSignal.any()` signal made from the source as aborted, then removes the source's `{ signal }` listeners, then runs its `abort` listeners. An `AbortSignal.any()` signal with an `abort` listener stays alive while a source can still abort it. One difference from a browser: a module-scope source stops keeping such a signal alive when the render that added the listener ends, so listeners don't pile up in a pooled engine.
   - Poison-on-error + post-reset heap watermark: any render that errors, times out, cancels, or exceeds the watermark destroys and replaces its `JSRuntime`.
   - Opt-in `quickjs.Config{FreshContextPerRequest: true}` boots a fresh engine from precompiled `.qjsb` bytecode per render and destroys it afterward (zero shared JS state).
   - Escapes `<`, `>`, `&`, `\u2028`, `\u2029` in all streamed `<script>` hydration payloads.

---

## 9. Production & Browser Guardrails

| Area | Design |
|---|---|
| **Navigation guards (`beforeLeave`, `useBeforeLeave`)** | Owned `History` wrapper stamps monotonic `__idx` in `history.state`; `popstate` rolls back on reject (`history.go(prev - next)`), plus `beforeunload` for tab close. |
| **Version skew across deploys** | Go sends `X-Build-ID` on `/_data`. On a mismatched `BuildID` the browser loads the destination in full, with its query and hash. A failed dynamic `import()` asks `/_data` again: another `BuildID` loads the page in full, the same one reports the error. If a page loaded this way still comes from the old build, its data load fails instead of loading the page again. |
| **Dev-mode HMR** | `gosolid({ go: { ... } })` puts Vite in front, proxies app requests to Go, and hot-reloads `/__gosolid/{routes.json,ssr.js}` into QuickJS (~50 ms client HMR, zero Go restart). |
| **Rapid-click races** | Monotonic `navId` + `AbortController` per navigation; aborts the previous `/_data` stream (cancelling Go goroutines) and drops stale chunks. |
| **Intent preloading** | `<Link preload="intent">` prefetches the route chunk and short-TTL `/_data` on pointer-enter/focus. |
| **Scroll & focus** | Scroll positions keyed by history `__idx` (restored on Back/Forward and, through `sessionStorage`, on reload; top/`#hash` on forward, once the view has loaded; preserved for background views); `onNavigate` hook for focus announcements. |
| **`<head>` management** | `route.head` renders into `<head>` on SSR, which holds the shell for the loaders it reads, and patches `document.title` + managed `<meta>` on client navigations. |
| **SSR XSS & isolation** | Escapes `<`, `>`, `&`, `\u2028`, `\u2029` in all streamed `<script>` JSON; resets or recycles pooled engines between renders; supports fresh-context-per-request mode. |

---

## 10. Repo Structure & Toolchain (`github.com/lunarhue/gosolid`)

All Go code and `go.mod` live cleanly under `go/` alongside the TypeScript workspaces under `packages/`:

```text
gosolid/
├── flake.nix                  # packages.gosolid + devShells.default (go, gcc, golangci-lint, bun, node) + devShells.e2e
├── package.json               # bun workspaces + catalog (TS 7, Vite 8, Solid 2, oxlint, tsdown, vitest)
├── oxlint.config.ts           # oxlint + oxlint-tsgolint (typeAware, denyWarnings)
├── tsconfig.base.json         # strict TS config
├── tsdown.base.ts             # ESM-only unbundled build + tsc declarations
├── vitest.base.ts             # vitest (unit + .test-d.ts + bench)
├── .changeset/                # @changesets/cli releases
│
├── go/
│   ├── go.mod                 # module github.com/lunarhue/gosolid/go (package gosolid has no external deps, engine/quickjs needs golang.org/x/net; Go tags: go/vX.Y.Z)
│   ├── doc.go                 # Empty root package, so `go get .../go@latest` adds the engine's go.sum entries
│   ├── .golangci.yml          # golangci-lint v2
│   ├── cmd/gosolid/           # CLI (`gosolid gen`, `gosolid stop`)
│   ├── cmd/gosolid-ssr/       # SSR worker process for CGO_ENABLED=0 app servers (needs cgo)
│   ├── gosolid/               # Core Go SDK (`import "github.com/lunarhue/gosolid/go/gosolid"`, zero CGO)
│   ├── codegen/               # Go -> server.d.ts analyzer/emitter
│   ├── engine/
│   │   └── quickjs/           # quickjs-ng Runtime + pool + event loop
│   │       └── clib/          # Isolated quickjs-ng C amalgamation (~2 s incremental Go builds)
│   └── runtime/
│       └── ipc/               # Unix-socket SSR transport: pure-Go Client (a Runtime) + Server (zero CGO)
│           └── worker/        # QuickJS worker built on ipc.Server (needs cgo)
│
├── packages/
│   ├── router/                # @lunarhue/gosolid (ESM-only Solid 2.0 router)
│   ├── vite/                  # @lunarhue/gosolid-vite (Vite 8 plugin + route/typegen)
│   ├── cli/                   # @lunarhue/gosolid-cli (npm wrapper for the Go CLI)
│   └── create-gosolid/        # @lunarhue/create-gosolid (app scaffolder)
│
├── contract/                  # Shared routes.json + /_data NDJSON fixtures tested by BOTH `go test` and `vitest`
├── examples/                  # Separate go.mod per example (basic, tailwind, peek-graphql)
├── e2e/                       # Playwright Chromium suite against real compiled Go binaries
└── scripts/                   # pack.ts, fuzz.ts, check-consumer-types.ts, release-cli.ts
```

- **Quality gates:** `go test -race ./...`, `bun run test:fuzz`, `golangci-lint run`, `vitest run`, `oxlint`, `tsc`, `publint`, `attw`, `size-limit`, `check:consumer-types`, and `e2e`.
- **Roadmap & release plan:** See [ROADMAP.md](../ROADMAP.md) for current `0.1.x` milestones, `0.2.0` out-of-process SSR isolation (`go/runtime/ipc`), and the path to `1.0`.
