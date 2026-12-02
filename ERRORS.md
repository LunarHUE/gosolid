# SolidGo error codes

Every error SolidGo raises on purpose starts with `solidgo[SGnnn]:`. Find the code below, then open the Source file for the exact check.

The hundreds digit says where the error comes from:

| Range | Where |
| --- | --- |
| SG1xx | Vite import boundaries |
| SG2xx | Route tree (file-system routes) |
| SG3xx | Route manifest (`meta`, `data`) |
| SG4xx | Build and dev wiring |
| SG5xx | Router runtime |
| SG6xx | `/_data` stream on the client |
| SG7xx | Go registration panics |
| SG8xx | Go config and runtime |
| SG9xx | Go request validation |

Go sentinels keep their names, so `errors.Is(err, solidgo.ErrBadPath)` still works. A `DataLoadError` keeps its `code` (`not_found`, `network_error`, ...); only its `message` carries the SG code. A code that is no longer raised stays here with `(removed)` in its heading.

## SG101 client module in server bundle
Cause: The server bundle imports a `.client` module, or a module only the browser may load, and QuickJS would run it during SSR.
Fix: Load it with `clientOnly(() => import("./x.client"))`, or import only its types with `import type`.
Source: packages/vite/src/boundaries.ts
Related: SG102

## SG102 server module in browser bundle
Cause: The browser build imports a `.server` module, which would ship server code to the client.
Fix: Import only its types with `import type`, or move the shared code to a module without `.server`.
Source: packages/vite/src/boundaries.ts
Related: SG101

## SG103 Node built-in in server bundle
Cause: The SSR bundle imports a Node built-in (`fs`, `node:path`, ...). QuickJS has none of them.
Fix: Do the work in a Go capability and read it through `data`, or keep the import out of code the server entry reaches.
Source: packages/vite/src/index.ts

## SG201 invalid route folder
Cause: A folder under the routes directory isn't a valid literal, `[param]`, `[...splat]` or `(group)` segment.
Fix: Rename the folder. Param names must be identifiers, and literals can't hold `[]{}()%?#`, spaces or backslashes.
Source: packages/vite/src/routes.ts

## SG202 page.tsx and page.client.tsx in one folder
Cause: One folder has both a server-rendered page and a client-only page.
Fix: Keep `page.tsx` for a page the server renders, or `page.client.tsx` for one only the browser renders.
Source: packages/vite/src/routes.ts

## SG203 duplicate special file
Cause: One folder has two files of the same kind (`layout`, `error`, `not-found` or `page`), say `layout.tsx` and `layout.jsx`.
Fix: Delete one.
Source: packages/vite/src/routes.ts

## SG204 splat not last
Cause: A `[...name]` folder has more route segments below it.
Fix: Make the splat the last segment of the route path.
Source: packages/vite/src/routes.ts

## SG205 nested not-found
Cause: A `not-found` file sits below the top of the routes folder.
Fix: Move it to the routes root, or into a top-level route group.
Source: packages/vite/src/routes.ts
Related: SG207

## SG206 duplicate param
Cause: One route path uses the same param name twice, as in `[id]/x/[id]`.
Fix: Rename one of them.
Source: packages/vite/src/routes.ts

## SG207 two not-found routes
Cause: More than one top-level route group has a `not-found` file.
Fix: Keep one.
Source: packages/vite/src/routes.ts
Related: SG205

## SG208 routes match the same paths
Cause: Two routes resolve to the same pattern. Route groups add no URL segment, and param names don't tell routes apart.
Fix: Merge the routes or give one a different literal segment.
Source: packages/vite/src/routes.ts
Related: SG209

## SG209 ambiguous routes
Cause: Two routes overlap and neither is more specific, so Go's `net/http` mux would refuse them.
Fix: Add a literal segment to one so it wins, or restructure the folders.
Source: packages/vite/src/routes.ts
Related: SG208

## SG301 value JSON can't hold
Cause: A `meta` rule or `data` input holds `undefined`, a function, `NaN`, `Infinity`, a class instance or something else that isn't JSON.
Fix: Use only strings, finite numbers, booleans, `null`, arrays and plain objects.
Source: packages/vite/src/manifest.ts

## SG302 unknown param reference
Cause: A `data` input uses `{ $param: "x" }`, but the route has no param `x`.
Fix: Match the name to a `[x]` folder in the route path.
Source: packages/vite/src/manifest.ts

## SG303 empty search param name
Cause: A `data` input uses `{ $search: "" }`.
Fix: Name the search param to read.
Source: packages/vite/src/manifest.ts

## SG304 meta not an object
Cause: `export const meta` is not a plain object.
Fix: Export an object whose keys are middleware names and whose values are their JSON rules.
Source: packages/vite/src/manifest.ts

## SG305 invalid meta key
Cause: A `meta` key is not a valid middleware name.
Fix: Use the name the Go side passes to `app.Use`. Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: packages/vite/src/manifest.ts
Related: SG705

## SG306 data not an object
Cause: `export const data` is not a plain object.
Fix: Export an object of `cap(...)` descriptors.
Source: packages/vite/src/manifest.ts

## SG307 empty data key
Cause: `export const data` has a `""` key.
Fix: Give every data key a name.
Source: packages/vite/src/manifest.ts

## SG308 reserved data key
Cause: A data key starts with `$`. SolidGo uses `$layout[i].` for layout keys.
Fix: Rename the key.
Source: packages/vite/src/manifest.ts

## SG309 data entry isn't a descriptor
Cause: A `data` value is not `{ capability, input }`.
Fix: Build each entry with `cap()` from `capabilities.gen.ts` (or `@lunarhue/solidgo`).
Source: packages/vite/src/manifest.ts

## SG310 invalid capability name
Cause: A `data` descriptor names a capability that isn't a valid name.
Fix: Use the name the Go side passes to `app.Handle`.
Source: packages/vite/src/manifest.ts
Related: SG702

## SG401 dev ssr environment can't run modules
Cause: The dev server's `ssr` environment is not runnable, so the plugin can't import routes to read `meta` and `data`.
Fix: Don't replace the default `ssr` environment with a non-runnable one in `vite.config.ts`.
Source: packages/vite/src/build.ts

## SG402 no ssr environment
Cause: The Vite config has no `ssr` environment to bundle the server entry.
Fix: Keep the `ssr` environment the `solidgo()` plugin sets up.
Source: packages/vite/src/build.ts

## SG403 ssr build produced no ssr.js
Cause: The server build finished without writing `ssr.js`.
Fix: Check `ssrEntry` in `solidgo()` and that the server entry exports `createServerEntry(...)`.
Source: packages/vite/src/build.ts

## SG404 client manifest has no entry
Cause: The client build's Vite manifest has no entry chunk.
Fix: Check `clientEntry` in `solidgo()` and that the client entry exists.
Source: packages/vite/src/virtual.ts

## SG405 client manifest missing
Cause: The server bundle was built before the client build wrote its manifest.
Fix: Run `vite build`, which builds the client environment first.
Source: packages/vite/src/virtual.ts

## SG406 no server entry in dev
Cause: The dev endpoint `/__solidgo/ssr.js` can't find the server entry.
Fix: Create the file, or set `ssrEntry` in `solidgo()`.
Source: packages/vite/src/dev.ts

## SG407 wrong method on a dev endpoint
Cause: A request used a method a `/__solidgo/*` dev endpoint doesn't take.
Fix: Use GET or HEAD, or POST for `/__solidgo/server-ready`. The Go dev proxy does this for you.
Source: packages/vite/src/dev.ts

## SG408 watch command failed
Cause: A command the dev plugin runs on change exited non-zero or couldn't start.
Fix: Run the command by hand and fix the error it prints.
Source: packages/vite/src/dev.ts

## SG409 go step failed
Cause: `solidgo gen` or `go build` failed under the `go` option of `solidgo()`.
Fix: Read the compiler output printed below the line. The previous server keeps running.
Source: packages/vite/src/go-dev.ts

## SG410 go server exited
Cause: The Go dev server exited on its own.
Fix: Read its log above. The plugin restarts it on the next source change.
Source: packages/vite/src/go-dev.ts

## SG411 go server couldn't start
Cause: The built Go binary couldn't be spawned.
Fix: Check the `go` option's `dir` and that the build wrote the binary.
Source: packages/vite/src/go-dev.ts

## SG412 go option in middleware mode
Cause: The `go` option needs Vite's own HTTP server, and Vite runs in middleware mode.
Fix: Drop the `go` option there, or run Vite as its own server.
Source: packages/vite/src/go-dev.ts

## SG501 createBrowserHistory without a window
Cause: `createBrowserHistory()` ran where there is no `window`, such as during SSR.
Fix: Create the history in the client entry only. The server uses a memory history.
Source: packages/router/src/history.ts

## SG502 navigation to another origin
Cause: A history push or replace got a URL on another origin.
Fix: Use a full page load (`location.assign`) for other origins.
Source: packages/router/src/history.ts

## SG503 no history entry
Cause: A memory history was asked for an entry index it doesn't have.
Fix: Check the index passed to the memory history.
Source: packages/router/src/history.ts

## SG504 scrolling without a window
Cause: Scroll restoration ran where there is no `window`.
Fix: Call it in the browser only.
Source: packages/router/src/scroll.ts

## SG505 href missing a param
Cause: `href()` got a route path with a `[param]`, but no value for it.
Fix: Pass every param the route path names.
Source: packages/router/src/href.ts

## SG506 no #app to hydrate
Cause: `hydrateApp()` found no element with `id="app"`, and no `root` option was passed.
Fix: Render `<Outlet>` in the server document, which writes `<div id="app">`, or pass `root`.
Source: packages/router/src/client.ts

## SG507 document part outside the document
Cause: `<Head>`, `<Outlet>` or `<Scripts>` rendered outside `createServerEntry`'s document.
Fix: Render it inside the document function passed to `createServerEntry`.
Source: packages/router/src/server.ts

## SG508 async search schema
Cause: A route's search schema returned a Promise. Search parsing runs on every navigation and must be sync.
Fix: Use a sync Standard Schema (valibot, zod, arktype) with no async refinements.
Source: packages/router/src/router.ts

## SG509 RouterView without a history
Cause: `<RouterView>` rendered with no history from props or an enclosing router.
Fix: Pass `history`, or render it inside the app the entries create.
Source: packages/router/src/router.ts

## SG510 no RouterView to navigate
Cause: A navigation found no mounted `<RouterView>`, or none with the `view` name it was given.
Fix: Navigate from inside a mounted view, or check the `view` name.
Source: packages/router/src/router.ts

## SG601 data key failed to load
Cause: A `DataRead` settled with a `DataLoadError`. Its `code` says why: a Go loader failed with an opaque server code (`not_found`, `loader_failed`, `timeout`, `forbidden`, `bad_path`), or the client hit `network_error` (the request failed or had no body), `bad_frame` (a line wasn't a valid frame), `stream_truncated` (the stream ended before its last frame) or `key_missing` (the stream finished without the key).
Fix: Branch on `error.code` in the page, never on the message. For a server code, read the Go log line `solidgo: /_data loader failed`. For `key_missing`, check the key is in the route's `export const data` and rebuild. For `bad_frame` or `stream_truncated`, check what sits between client and server, and the Go log for that request. `retry()` loads the key again.
Source: packages/router/src/data-client.ts
Related: SG602

## SG602 invalid NDJSON frame
Cause: `readNDJSON` or `parseFrame` got a line that isn't valid JSON or a known frame. The error is a `DataStreamError` with the line in `.line`. The data client reports it as `bad_frame`.
Fix: Check what wrote to the `/_data` response, such as a proxy or a middleware writing to the body.
Source: packages/router/src/ndjson.ts
Related: SG601

## SG603 no global fetch
Cause: The data client ran where there is no global `fetch` and none was passed.
Fix: Pass `fetch` in the data client options.
Source: packages/router/src/data-client.ts

## SG701 nil capability endpoint
Cause: `app.Handle(name, nil)`.
Fix: Pass a capability built with `solidgo.NewLoader`, `NewLoaderNoInput` or `NewCapability`.
Source: go/solidgo/app.go

## SG702 invalid capability name
Cause: `app.Handle` got a name that isn't valid.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/solidgo/app.go
Related: SG310

## SG703 capability registered twice
Cause: Two `app.Handle` calls used one name.
Fix: Register each name once.
Source: go/solidgo/app.go

## SG704 nil middleware
Cause: `app.Use(name, nil)`.
Fix: Pass a middleware built with `solidgo.NewMiddleware`.
Source: go/solidgo/app.go

## SG705 invalid middleware name
Cause: `app.Use` got a name that isn't valid.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/solidgo/app.go
Related: SG305

## SG706 middleware registered twice
Cause: Two `app.Use` calls used one name.
Fix: Register each name once.
Source: go/solidgo/app.go

## SG707 nil function in a constructor
Cause: `NewLoader`, `NewLoaderNoInput`, `NewCapability` or `NewMiddleware` got a nil function.
Fix: Pass the function.
Source: go/solidgo/capability.go

## SG708 nil Loader, Capability or Middleware
Cause: A nil or zero-value `Loader`, `Capability` or `Middleware` was registered.
Fix: Build it with its constructor (`NewLoader`, `NewCapability`, `NewMiddleware`).
Source: go/solidgo/capability.go

## SG709 invalid client meta key
Cause: `app.AllowClientMeta` got a key that isn't a valid name.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/solidgo/middleware.go

## SG801 WithDist has no build
Cause: The `fs.FS` passed to `WithDist` doesn't hold a Vite build.
Fix: Run `vite build` before `go build`, and embed the build directory.
Source: go/solidgo/app.go

## SG802 routes.json invalid
Cause: The build's `routes.json` failed to load or validate.
Fix: Rebuild with matching `@lunarhue/solidgo-vite` and Go module versions. The wrapped error names the route.
Source: go/solidgo/app.go

## SG803 build ID
Cause: Hashing the build to get its ID failed.
Fix: Check the embedded build files are readable, or set the ID with `WithBuildID`.
Source: go/solidgo/app.go

## SG804 runtime factory without a build
Cause: `WithRuntimeFactory` is set, but there is no `WithDist` or `WithDevProxy`.
Fix: Set `WithDist`, or `WithDevProxy` in dev.
Source: go/solidgo/app.go

## SG805 SSR bundle unreadable
Cause: The build has no readable `ssr.js`.
Fix: Run `vite build`, or set `WithDevProxy` in dev.
Source: go/solidgo/app.go

## SG806 runtime build failed
Cause: The runtime factory failed to build a runtime from `ssr.js`.
Fix: Read the wrapped error. A Node built-in or browser global at module scope is the usual cause.
Source: go/solidgo/app.go
Related: SG103

## SG807 runtime factory returned nil
Cause: The runtime factory returned a nil runtime and no error.
Fix: Return a runtime or an error from the factory.
Source: go/solidgo/app.go

## SG808 WithDevProxy URL
Cause: `WithDevProxy` got a value that isn't an http(s) URL with a host.
Fix: Pass the Vite dev server URL, such as `http://localhost:5173`.
Source: go/solidgo/devproxy.go

## SG809 dev server unreachable
Cause: The Go dev proxy couldn't reach the Vite dev server (HTTP 502).
Fix: Start Vite, or check the `WithDevProxy` URL.
Source: go/solidgo/devproxy.go

## SG810 dev server-ready refused
Cause: The Vite dev server answered `/__solidgo/server-ready` with an error status.
Fix: Check that the Vite config uses the `solidgo()` plugin.
Source: go/solidgo/devproxy.go
Related: SG407

## SG811 runtime busy
Cause: Every SSR engine was in use. `errors.Is(err, solidgo.ErrRuntimeBusy)`; the server answers 503.
Fix: Raise `quickjs.Config.PoolSize`, or make renders faster. The client sees `Retry-After: 1`.
Source: go/solidgo/ssr.go

## SG812 undeclared capability
Cause: SSR called a capability the matched route's `data` doesn't declare. `errors.Is(err, solidgo.ErrUndeclaredCapability)`.
Fix: Add the capability to the route's `export const data`, then rebuild.
Source: go/solidgo/ssr.go

## SG813 no runtime configured
Cause: A page request arrived and the app has no SSR runtime (HTTP 503).
Fix: Set `WithRuntimeFactory` or `WithRuntime`.
Source: go/solidgo/ssr.go

## SG814 unknown capability
Cause: `routes.json` names a capability the Go app never registered. `errors.Is(err, solidgo.ErrUnknownCapability)`.
Fix: Register it with `app.Handle`, then run `solidgo gen` to refresh `capabilities.gen.ts`.
Source: go/solidgo/capability.go

## SG815 unknown middleware
Cause: A route's `meta` names a middleware the Go app never registered. `errors.Is(err, solidgo.ErrUnknownMiddleware)`.
Fix: Register it with `app.Use`, or remove the `meta` key.
Source: go/solidgo/capability.go

## SG816 missing param
Cause: A data input refers to a param the match didn't produce. `errors.Is(err, solidgo.ErrMissingParam)`.
Fix: Rebuild so `routes.json` matches the route folders.
Source: go/solidgo/router.go

## SG817 middleware failed
Cause: A middleware returned an error that isn't `solidgo.Redirect` or `solidgo.Status`.
Fix: Return `solidgo.Redirect(...)` or `solidgo.Status(...)` to control the response, or fix the error the middleware wraps.
Source: go/solidgo/capability.go

## SG901 bad path
Cause: A request path is unsafe: empty, scheme-relative, with `..`, a control character or a backslash. `errors.Is(err, solidgo.ErrBadPath)`.
Fix: Nothing on the server. Clients get a 400. Check links that build paths by hand.
Source: go/solidgo/validate.go

## SG902 unsafe redirect
Cause: `solidgo.Redirect` or `ExternalRedirect` got a target that could leave the origin or holds a control character. `errors.Is(err, solidgo.ErrBadRedirect)`.
Fix: Redirect to a same-origin path, or use `ExternalRedirect` with an absolute http(s) URL.
Source: go/solidgo/validate.go

## SG903 body too large
Cause: A request body passed `Limits.MaxBodyBytes`. `errors.Is(err, solidgo.ErrBodyTooLarge)`.
Fix: Raise the limit with `WithLimits`, or send less.
Source: go/solidgo/validate.go

## SG904 JSON nested too deeply
Cause: A JSON input passed the nesting limit. `errors.Is(err, solidgo.ErrJSONTooDeep)`.
Fix: Flatten the input, or raise the limit with `WithLimits`.
Source: go/solidgo/validate.go

## SG905 too many views
Cause: One request asked for more views than `Limits.MaxViewsPerRequest`. `errors.Is(err, solidgo.ErrTooManyViews)`.
Fix: Mount fewer named views, or raise the limit with `WithLimits`.
Source: go/solidgo/validate.go

## SG906 bad status code
Cause: `solidgo.Status` got a code outside 400–599. `errors.Is(err, solidgo.ErrBadStatus)`.
Fix: Use a 4xx or 5xx code. Use `Redirect` for 3xx.
Source: go/solidgo/control.go

## SG907 bad input
Cause: A capability input or middleware rule didn't decode into its Go type. `errors.Is(err, solidgo.ErrBadInput)`.
Fix: Match the `cap()` input or `meta` rule to the Go struct. `solidgo gen` keeps the TS types in step.
Source: go/solidgo/capability.go
