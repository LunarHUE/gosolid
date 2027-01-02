# GoSolid error codes

Every error GoSolid raises on purpose starts with `gosolid[GSnnn]:`. Find the code below, then open the Source file for the exact check.

The hundreds digit says where the error comes from:

| Range | Where |
| --- | --- |
| GS1xx | Vite import boundaries |
| GS2xx | Route tree (file-system routes) |
| GS3xx | Route manifest (`meta`, `data`) |
| GS4xx | Build and dev wiring |
| GS5xx | Router runtime |
| GS6xx | `/_data` stream on the client |
| GS7xx | Go registration panics |
| GS8xx | Go config and runtime |
| GS9xx | Go request validation |

Go sentinels keep their names, so `errors.Is(err, gosolid.ErrBadPath)` still works. A `DataLoadError` keeps its `code` (`not_found`, `network_error`, ...); only its `message` carries the GS code. A code that is no longer raised stays here with `(removed)` in its heading.

## GS101 client module in server bundle
Cause: The server bundle imports a `.client` module, or a module only the browser may load, and QuickJS would run it during SSR.
Fix: Default-import a component from a `.client.tsx` file (`import Chart from "./Chart.client"`), which the plugin turns into a `clientOnly()` component. Named, namespace and side-effect imports and re-exports of one stay errors: in a barrel, write the default import and then `export { Chart }`. Load anything else with `clientOnly(() => import("./x.client"))` or inside `if (!isServer) { … }`, or import only its types with `import type`.
Source: packages/vite/src/boundaries.ts
Related: GS102

## GS102 server module in browser bundle
Cause: The browser build imports a `.server` module, which would ship server code to the client.
Fix: Import only its types with `import type`, or move the shared code to a module without `.server`.
Source: packages/vite/src/boundaries.ts
Related: GS101

## GS103 Node built-in in server bundle
Cause: The SSR bundle imports a Node built-in (`fs`, `node:path`, ...). QuickJS has none of them.
Fix: Do the work in a Go server function and read it through `data`, or keep the import out of code the server entry reaches.
Source: packages/vite/src/index.ts

## GS104 browser global read during SSR
Cause: Static analysis of an SSR module found an unguarded browser global read at module top-level scope, or inside the first function of Solid 2's `createEffect`, `createRenderEffect`, or `createMemo` (which runs during SSR).
Fix: Guard with `isServer` or `typeof <global> !== "undefined"`, move side effects to `onSettled()` or the second function of `createEffect()`, wrap inline JSX in `<ClientOnly>`, or move the component to a `.client.tsx` file and import its default. Configure via `gosolid({ ssrGlobals: "warn" | "error" | "off" })`.
Source: packages/vite/src/ssr-globals.ts
Related: GS820

## GS201 invalid route folder
Cause: A folder under the routes directory isn't a valid literal, `[param]`, `[...splat]`, `[[...optional]]` or `(group)` segment.
Fix: Rename the folder. Param names must be identifiers, and literals can't hold `[]{}()%?#`, spaces or backslashes.
Source: packages/vite/src/routes.ts

## GS202 page.tsx and page.client.tsx in one folder
Cause: One folder has both a server-rendered page and a client-only page.
Fix: Keep `page.tsx` for a page the server renders, or `page.client.tsx` for one only the browser renders.
Source: packages/vite/src/routes.ts

## GS203 duplicate special file
Cause: One folder has two files of the same kind (`layout`, `error`, `not-found` or `page`), say `layout.tsx` and `layout.jsx`.
Fix: Delete one.
Source: packages/vite/src/routes.ts

## GS204 splat not last
Cause: A `[...name]` or `[[...name]]` folder has more route segments below it, as in `docs/[[...slug]]/more/page.tsx`.
Fix: Make the splat or optional catch-all the last segment of the route path. Route groups below it are fine.
Source: packages/vite/src/routes.ts

## GS205 nested not-found
Cause: A `not-found` file sits below the top of the routes folder.
Fix: Move it to the routes root, or into a top-level route group.
Source: packages/vite/src/routes.ts
Related: GS207

## GS206 duplicate param
Cause: One route path uses the same param name twice, as in `[id]/x/[id]`.
Fix: Rename one of them.
Source: packages/vite/src/routes.ts

## GS207 two not-found routes
Cause: More than one top-level route group has a `not-found` file.
Fix: Keep one.
Source: packages/vite/src/routes.ts
Related: GS205

## GS208 routes match the same paths
Cause: Two routes resolve to the same pattern. Route groups add no URL segment, and param names don't tell routes apart. A `[[...name]]` route also matches the path without it, so `docs/page.tsx` beside `docs/[[...slug]]/page.tsx` both take `/docs`, and `docs/[...a]` beside `docs/[[...b]]` both take everything under `/docs/`.
Fix: Merge the routes or give one a different literal segment. To serve `/docs` and everything below it from one page, keep only `docs/[[...slug]]/page.tsx`.
Source: packages/vite/src/routes.ts
Related: GS209

## GS209 ambiguous routes
Cause: Two routes overlap and neither is more specific, so Go's `net/http` mux would refuse them.
Fix: Add a literal segment to one so it wins, or restructure the folders.
Source: packages/vite/src/routes.ts
Related: GS208

## GS301 value JSON can't hold
Cause: A `meta` rule or `data` input holds `undefined`, a function, `NaN`, `Infinity`, a class instance or something else that isn't JSON.
Fix: Use only strings, finite numbers, booleans, `null`, arrays and plain objects.
Source: packages/vite/src/manifest.ts

## GS302 unknown param reference
Cause: A `data` input uses `{ $param: "x" }`, but the route has no param `x`.
Fix: Match the name to a `[x]` folder in the route path.
Source: packages/vite/src/manifest.ts

## GS303 empty search param name
Cause: A `data` input uses `{ $search: "" }`.
Fix: Name the search param to read.
Source: packages/vite/src/manifest.ts

## GS304 meta not an object
Cause: `export const meta` is not a plain object.
Fix: Export an object whose keys are middleware names and whose values are their JSON rules.
Source: packages/vite/src/manifest.ts

## GS305 invalid meta key
Cause: A `meta` key is not a valid middleware name.
Fix: Use the name the Go side passes to `app.Use`. Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: packages/vite/src/manifest.ts
Related: GS705

## GS306 data not an object
Cause: `export const data` is not a plain object.
Fix: Export an object of `call(...)` descriptors.
Source: packages/vite/src/manifest.ts

## GS307 empty data key
Cause: `export const data` has a `""` key.
Fix: Give every data key a name.
Source: packages/vite/src/manifest.ts

## GS308 reserved data key
Cause: A data key starts with `$`. GoSolid uses `$layout[i].` for layout keys.
Fix: Rename the key.
Source: packages/vite/src/manifest.ts

## GS309 data entry isn't a descriptor
Cause: A `data` value is not `{ call, input }`, or its `optional` is something other than `true`.
Fix: Build each entry with `call()` from `@lunarhue/gosolid`, wrapped in `optional()` if the page can do without it. `call()` is typed by `.gosolid/server.d.ts`.
Source: packages/vite/src/manifest.ts

## GS310 invalid call name
Cause: A `data` descriptor calls a server function by a name that isn't valid.
Fix: Use the name the Go side passes to `app.Handle`.
Source: packages/vite/src/manifest.ts
Related: GS702

## GS311 meta or data exported outside route
Cause: A page or layout still has `export const meta` or `export const data` instead of putting them in `route`.
Fix: Move the export into `export const route = defineRoute({ meta, data })`.
Source: packages/vite/src/manifest.ts

## GS312 route export isn't a plain object
Cause: The `route` export is not a plain object, so the build can't read `meta` and `data` from it.
Fix: Build it with `defineRoute({ ... })`, which returns a plain object.
Source: packages/vite/src/manifest.ts

## GS401 dev ssr environment can't run modules
Cause: The dev server's `ssr` environment is not runnable, so the plugin can't import routes to read `meta` and `data`.
Fix: Don't replace the default `ssr` environment with a non-runnable one in `vite.config.ts`.
Source: packages/vite/src/build.ts

## GS402 no ssr environment
Cause: The Vite config has no `ssr` environment to bundle the server entry.
Fix: Keep the `ssr` environment the `gosolid()` plugin sets up.
Source: packages/vite/src/build.ts

## GS403 ssr build produced no ssr.js
Cause: The server build finished without writing `ssr.js`.
Fix: Check `ssrEntry` in `gosolid()` and that the server entry exports `createServerEntry(...)`.
Source: packages/vite/src/build.ts

## GS404 client manifest has no entry
Cause: The client build's Vite manifest has no entry chunk.
Fix: Check `clientEntry` in `gosolid()` and that the client entry exists.
Source: packages/vite/src/virtual.ts

## GS405 client manifest missing
Cause: The server bundle was built before the client build wrote its manifest.
Fix: Run `vite build`, which builds the client environment first.
Source: packages/vite/src/virtual.ts

## GS406 no server entry in dev
Cause: The dev endpoint `/__gosolid/ssr.js` can't find the server entry.
Fix: Create the file, or set `ssrEntry` in `gosolid()`.
Source: packages/vite/src/dev.ts

## GS407 wrong method on a dev endpoint
Cause: A request used a method a `/__gosolid/*` dev endpoint doesn't take.
Fix: Use GET or HEAD, or POST for `/__gosolid/server-ready`. The Go dev proxy does this for you.
Source: packages/vite/src/dev.ts

## GS408 watch command failed
Cause: A command the dev plugin runs on change exited non-zero or couldn't start.
Fix: Run the command by hand and fix the error it prints.
Source: packages/vite/src/dev.ts

## GS409 go step failed
Cause: `gosolid gen` or `go build` failed under the `go` option of `gosolid()`.
Fix: Read the compiler output printed below the line. The previous server keeps running.
Source: packages/vite/src/go-dev.ts

## GS410 go server exited
Cause: The Go dev server exited on its own.
Fix: Read its log above. The plugin restarts it on the next source change.
Source: packages/vite/src/go-dev.ts

## GS411 go server couldn't start
Cause: The built Go binary couldn't be spawned.
Fix: Check the `go` option's `dir` and that the build wrote the binary.
Source: packages/vite/src/go-dev.ts

## GS412 go option in middleware mode
Cause: The `go` option needs Vite's own HTTP server, and Vite runs in middleware mode.
Fix: Drop the `go` option there, or run Vite as its own server.
Source: packages/vite/src/go-dev.ts

## GS413 root.tsx or app.tsx left over
Cause: `src/root.tsx` or `src/app.tsx` exists while gosolid generates the entries. Since 0.2.0 it reads neither.
Fix: Move the providers, CSS imports and secondary `<RouterView>`s into the default export of `src/routes/layout.tsx`, around `props.children`. Move a custom `<html>` into `export function Document(props: DocumentProps)` in the same file. Then delete the old file.
Source: packages/vite/src/index.ts

## GS414 unsafeHydrateDocument without a root layout
Cause: The `unsafeHydrateDocument` option is on, and the app has no `src/routes/layout.tsx` to render `<html>`.
Fix: Add `src/routes/layout.tsx` whose default export renders `<html>` with `<Head />` and `<Scripts />`, or turn the option off.
Source: packages/vite/src/index.ts

## GS415 leftover go server didn't stop
Cause: A Go dev server an earlier `vite` run left running, as `.gosolid/tmp/server.pid` records it, outlived SIGTERM and SIGKILL, so the new server may find its port taken.
Fix: Check that process (`ps -p <pid>`), stop it by hand, and run `gosolid stop` to clear the record.
Source: packages/vite/src/go-dev.ts

## GS416 @lunarhue/gosolid-intl not installed
Cause: `gosolid({ intl: { locales: [...] } })` was configured, but `@lunarhue/gosolid-intl` could not be resolved from the app root.
Fix: Install `@lunarhue/gosolid-intl` (for example `bun add @lunarhue/gosolid-intl`), or remove the `intl` option and format values in Go.
Source: packages/vite/src/index.ts
Related: GS822

## GS501 createBrowserHistory without a window
Cause: `createBrowserHistory()` ran where there is no `window`, such as during SSR.
Fix: Create the history in the client entry only. The server uses a memory history.
Source: packages/router/src/history.ts

## GS502 navigation to another origin
Cause: A history push or replace got a URL on another origin.
Fix: Use a full page load (`location.assign`) for other origins.
Source: packages/router/src/history.ts

## GS503 no history entry
Cause: A memory history was asked for an entry index it doesn't have.
Fix: Check the index passed to the memory history.
Source: packages/router/src/history.ts

## GS504 scrolling without a window
Cause: Scroll restoration ran where there is no `window`.
Fix: Call it in the browser only.
Source: packages/router/src/scroll.ts

## GS505 href missing a param
Cause: `href()` got a route path with a `[param]`, but no value for it.
Fix: Pass every param the route path names.
Source: packages/router/src/href.ts

## GS506 no #app to hydrate
Cause: `hydrateApp()` found no element with `id="app"`, and no `root` option was passed.
Fix: Render `<Outlet>` in the server document, which writes `<div id="app">`, or pass `root`.
Source: packages/router/src/client.ts

## GS507 document part outside the document
Cause: `<Head>` or `<Scripts>` rendered on the server outside `createServerEntry`'s document.
Fix: Render it in the root layout's `Document`, or in its default export with `unsafeHydrateDocument`.
Source: packages/router/src/document.ts

## GS508 async search schema
Cause: A route's search schema returned a Promise. Search parsing runs on every navigation and must be sync.
Fix: Use a sync Standard Schema (valibot, zod, arktype) with no async refinements.
Source: packages/router/src/router.ts

## GS509 RouterView without a history
Cause: `<RouterView>` rendered with no history from props or an enclosing router.
Fix: Pass `history`, or render it inside the app the entries create.
Source: packages/router/src/router.ts

## GS510 no RouterView to navigate
Cause: A navigation or `useBeforeLeave()` found no mounted `<RouterView>`, or none with the `view` name it was given. `useBeforeLeave()` checks again once the render settles before it throws.
Fix: Navigate or call `useBeforeLeave()` from inside a mounted view, or check the `view` name.
Source: packages/router/src/router.ts

## GS511 unsafe query view path
Cause: A push, replace or `href()` of a `createQueryViewHistory` resolved to a path the history wouldn't read back from its param: one starting with `//`, or with a backslash, a control character or a `..` segment, encoded or not.
Fix: Pass a same-origin path such as `/details/42`. A full URL needs a full page load instead.
Source: packages/router/src/history.ts

## GS601 data key failed to load
Cause: A `DataRead` settled with a `DataLoadError`. Its `code` says why: a Go loader failed with an opaque server code (`not_found`, `loader_failed`, `timeout`, `forbidden`, `bad_path`), or the client hit `network_error` (the request failed or had no body, or the server runs another build and a full page load still brought the old one), `bad_frame` (a line wasn't a valid frame), `stream_truncated` (the stream ended before its last frame) or `key_missing` (the stream finished without the key).
Fix: A required key shows `not-found.tsx` (`not_found`) or the nearest `error.tsx` on its own. Wrap the key in `optional()` to handle the failure in the page. Branch on `error.code`, never on the message. For a server code, read the Go log line `gosolid: /_data loader failed`. For `key_missing`, check the key is in the route's `export const data` and rebuild. For `bad_frame` or `stream_truncated`, check what sits between client and server, and the Go log for that request. `retry()` loads the key again.
Source: packages/router/src/data-client.ts
Related: GS602

## GS602 invalid NDJSON frame
Cause: `readNDJSON` or `parseFrame` got a line that isn't valid JSON or a known frame. The error is a `DataStreamError` with the line in `.line`. The data client reports it as `bad_frame`.
Fix: Check what wrote to the `/_data` response, such as a proxy or a middleware writing to the body.
Source: packages/router/src/ndjson.ts
Related: GS601

## GS603 no global fetch
Cause: The data client ran where there is no global `fetch` and none was passed.
Fix: Pass `fetch` in the data client options.
Source: packages/router/src/data-client.ts

## GS701 nil endpoint
Cause: `app.Handle(name, nil)`.
Fix: Pass a server function built with `gosolid.NewLoader`, `NewLoaderNoInput`, `NewRawLoader` or `NewFunc`.
Source: go/gosolid/app.go

## GS702 invalid call name
Cause: `app.Handle` got a name that isn't valid.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/gosolid/app.go
Related: GS310

## GS703 call registered twice
Cause: Two `app.Handle` calls used one name.
Fix: Register each name once.
Source: go/gosolid/app.go

## GS704 nil middleware
Cause: `app.Use(name, nil)`.
Fix: Pass a middleware built with `gosolid.NewMiddleware`.
Source: go/gosolid/app.go

## GS705 invalid middleware name
Cause: `app.Use` got a name that isn't valid.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/gosolid/app.go
Related: GS305

## GS706 middleware registered twice
Cause: Two `app.Use` calls used one name.
Fix: Register each name once.
Source: go/gosolid/app.go

## GS707 nil function in a constructor
Cause: `NewFunc`, `NewLoader`, `NewLoaderNoInput`, `NewRawLoader` or `NewMiddleware` got a nil function.
Fix: Pass the function.
Source: go/gosolid/call.go

## GS708 nil Func or Middleware
Cause: A nil or zero-value `Func` or `Middleware` was registered.
Fix: Build it with its constructor (`NewLoader`, `NewRawLoader`, `NewFunc`, `NewMiddleware`).
Source: go/gosolid/call.go

## GS709 invalid client meta key
Cause: `app.AllowClientMeta` got a key that isn't a valid name.
Fix: Use dot-separated parts of letters, digits, `_` and `-`, each starting with a letter, like `machine.get`.
Source: go/gosolid/middleware.go

## GS710 unknown function kind
Cause: `gosolid.WithKind` got a kind GoSolid doesn't have.
Fix: Pass `gosolid.KindLoader` or `gosolid.KindRawLoader`.
Source: go/gosolid/call.go

## GS801 WithDist has no build
Cause: The `fs.FS` passed to `WithDist` doesn't hold a Vite build.
Fix: Run `vite build` before `go build`, and embed the build directory.
Source: go/gosolid/app.go

## GS802 routes.json invalid
Cause: The build's `routes.json` failed to load or validate.
Fix: Rebuild with matching `@lunarhue/gosolid-vite` and Go module versions. The wrapped error names the route.
Source: go/gosolid/app.go

## GS803 build ID
Cause: Hashing the build to get its ID failed.
Fix: Check the embedded build files are readable, or set the ID with `WithBuildID`.
Source: go/gosolid/app.go

## GS804 runtime factory without a build
Cause: `WithRuntimeFactory` is set, but there is no `WithDist` or `WithDevProxy`.
Fix: Set `WithDist`, or `WithDevProxy` in dev.
Source: go/gosolid/app.go

## GS805 SSR bundle unreadable
Cause: The build has no readable `ssr.js`.
Fix: Run `vite build`, or set `WithDevProxy` in dev.
Source: go/gosolid/app.go

## GS806 runtime build failed
Cause: The runtime factory failed to build a runtime from `ssr.js`.
Fix: Read the wrapped error. A Node built-in or browser global at module scope is the usual cause.
Source: go/gosolid/app.go
Related: GS103

## GS807 runtime factory returned nil
Cause: The runtime factory returned a nil runtime and no error.
Fix: Return a runtime or an error from the factory.
Source: go/gosolid/app.go

## GS808 WithDevProxy URL
Cause: `WithDevProxy` got a value that isn't an http(s) URL with a host.
Fix: Pass the Vite dev server URL, such as `http://localhost:5173`.
Source: go/gosolid/devproxy.go

## GS809 dev server unreachable
Cause: The Go dev proxy couldn't reach the Vite dev server (HTTP 502).
Fix: Start Vite, or check the `WithDevProxy` URL.
Source: go/gosolid/devproxy.go

## GS810 dev server-ready refused
Cause: The Vite dev server answered `/__gosolid/server-ready` with an error status.
Fix: Check that the Vite config uses the `gosolid()` plugin.
Source: go/gosolid/devproxy.go
Related: GS407

## GS811 runtime busy
Cause: Every SSR engine was in use. `errors.Is(err, gosolid.ErrRuntimeBusy)`; the server answers 503.
Fix: Raise `quickjs.Config.PoolSize`, or make renders faster. The client sees `Retry-After: 1`.
Source: go/gosolid/ssr.go

## GS812 undeclared call
Cause: SSR asked for a data key, or a view, that the route Go matched doesn't declare. `errors.Is(err, gosolid.ErrUndeclaredCall)`.
Fix: Add the key to the route's `data`, then rebuild, so `routes.json` and the SSR bundle agree.
Source: go/gosolid/ssr.go

## GS813 no runtime configured
Cause: A page request arrived and the app has no SSR runtime (HTTP 503).
Fix: Set `WithRuntimeFactory` or `WithRuntime`.
Source: go/gosolid/ssr.go

## GS814 unknown call
Cause: `routes.json` names a server function the Go app never registered. `errors.Is(err, gosolid.ErrUnknownCall)`.
Fix: Register it with `app.Handle`, then run `gosolid gen` to refresh `.gosolid/server.d.ts`.
Source: go/gosolid/call.go

## GS815 unknown middleware
Cause: A route's `meta` names a middleware the Go app never registered. `errors.Is(err, gosolid.ErrUnknownMiddleware)`.
Fix: Register it with `app.Use`, or remove the `meta` key.
Source: go/gosolid/call.go

## GS816 missing param
Cause: A data input refers to a param the match didn't produce. `errors.Is(err, gosolid.ErrMissingParam)`.
Fix: Rebuild so `routes.json` matches the route folders.
Source: go/gosolid/router.go

## GS817 middleware failed
Cause: A middleware returned an error that isn't `gosolid.Redirect` or `gosolid.Status`, or it returned `gosolid.ExternalRedirect` on a client navigation. `/_data` can't redirect to another origin, so that request ends with status 500.
Fix: Return `gosolid.Redirect(...)` or `gosolid.Status(...)` to control the response, or fix the error the middleware wraps. For an external redirect, link to the route with a plain `<a>` instead of `<Link>`, or return `gosolid.Redirect` to a page on the same app that links out.
Source: go/gosolid/call.go

## GS818 dev mode not compiled in
Cause: `WithDevProxy` got a URL, but the binary was built without `-tags gosolid_dev`, so it has no dev proxy.
Fix: Run the app through `vite` with the `gosolid()` plugin's `go` option, which builds with the tag, or build it yourself with `go build -tags gosolid_dev`. In production, leave `GOSOLID_DEV` unset.
Source: go/gosolid/devoff.go
Related: GS808

## GS819 dev proxy host not loopback
Cause: `WithDevProxy` got a URL whose host isn't `localhost`, `127.0.0.1` or `[::1]`. The Vite dev server reads local files through `/@fs/`, so it must not be reached over the network.
Fix: Point `GOSOLID_DEV` at the dev server on a loopback address. To work on another machine, forward a local port to it.
Source: go/gosolid/devproxy.go
Related: GS808

## GS820 browser global read during SSR
Cause: Server rendering in QuickJS threw a `ReferenceError` for a browser-only or DOM global (`window`, `document`, `navigator`, `localStorage`, `ResizeObserver`, etc.). In Solid 2, the first function of `createEffect(compute, effect)` runs on the server via `serverEffect`.
Fix: Read browser globals inside `onSettled()`, the second function of `createEffect()`, or a `<ClientOnly>` boundary; guard conditional code with `isServer`; or move components that read browser globals at import time to a `.client.tsx` file and import their default, or to `page.client.tsx`.
Source: go/gosolid/ssrhint.go
Related: GS101

## GS821 Node global read during SSR
Cause: Server rendering in QuickJS threw a `ReferenceError` for a Node-only global (`process`, `Buffer`, `require`, `module`, `global`, `__dirname`, `__filename`). QuickJS has no Node runtime.
Fix: Use `import.meta.env` for build-time config, `Uint8Array` / `TextEncoder` / `atob` instead of `Buffer`, and Go server functions for server I/O.
Source: go/gosolid/ssrhint.go
Related: GS103

## GS822 omitted Web Platform global read during SSR
Cause: Server rendering in QuickJS threw a `ReferenceError` for a Web API intentionally omitted by default (`fetch`, `Request`, `Response`, `Intl`, or Streams/Blob APIs).
Fix: For data fetching (`fetch`/`Request`/`Response`), declare server functions in `route.data` and load them in Go. For `Intl`, format values in Go or opt in with `@lunarhue/gosolid-intl` and `gosolid({ intl: { locales: [...] } })`.
Source: go/gosolid/ssrhint.go

## GS823 WithRedirect config
Cause: `WithRedirect` got a bad `from` pattern, a bad `to` target or a status other than 301, 302, 303, 307 or 308. The wrapped error says which. A `to` that could leave the origin (`//evil.com`, `/\evil.com`, `javascript:`), a `{name}` that `from` doesn't define, or a `{name}` in the query, fragment or host all count as bad.
Fix: Write `from` as a clean path with `{name}` segments and an optional last `{name...}`, and `to` as a path starting with `/` or an absolute http(s) URL whose path uses only the wildcards of `from`.
Source: go/gosolid/rules.go
Related: GS902

## GS824 WithRewrite config
Cause: `WithRewrite` got a bad `from` pattern or a bad `to` path. A rewrite target must be a path on the same App: no absolute URL, no fragment, no `/__gosolid/` path, and only the wildcards `from` defines.
Fix: Use the pattern syntax of `WithRedirect`, with `to` a path starting with `/`. Use `WithRedirect` or `WithProxy` to send a request to another origin.
Source: go/gosolid/rules.go
Related: GS823, GS901

## GS825 WithProxy config
Cause: `WithProxy` got a prefix that isn't a clean path starting with `/`, a target that isn't an http(s) URL with a host, a target with userinfo or a fragment, or more than one `ProxyConfig`.
Fix: Pass a prefix such as `/api` and a target such as `http://127.0.0.1:8081`. Put upstream credentials in `ProxyConfig.ModifyRequest`, not the URL.
Source: go/gosolid/proxy.go

## GS826 WithTrailingSlash policy
Cause: `WithTrailingSlash` got a policy other than `redirect`, `always` or `preserve`, such as an empty flag or environment variable.
Fix: Pass `gosolid.TrailingSlashRedirect`, `gosolid.TrailingSlashAlways` or `gosolid.TrailingSlashPreserve`, or leave the option out for `redirect`.
Source: go/gosolid/trailingslash.go

## GS901 bad path
Cause: A request path is unsafe: empty, scheme-relative, with `..`, a control character or a backslash. `errors.Is(err, gosolid.ErrBadPath)`. With `WithRedirect`, `WithProxy` or `WithRewrite` set, every request path is checked before the rules run, and so is the path a rewrite builds.
Fix: Nothing on the server. Clients get a 400. Check links that build paths by hand.
Source: go/gosolid/validate.go

## GS902 unsafe redirect
Cause: `gosolid.Redirect` or `ExternalRedirect` got a target that could leave the origin or holds a control character, or a `WithRedirect` rule built one from a request's path values (the request gets 400). `errors.Is(err, gosolid.ErrBadRedirect)`.
Fix: Redirect to a same-origin path, or use `ExternalRedirect` with an absolute http(s) URL.
Source: go/gosolid/validate.go

## GS903 body too large
Cause: A JSON body or a server function input passed `Limits.MaxBodyBytes`. An input built from the URL counts, such as a long `?q=` that a route passes with `query("q")`. `errors.Is(err, gosolid.ErrBodyTooLarge)`. When a required input of the page is too large, a cold load answers HTTP 413 if the shell hasn't gone out yet. On `/_data` the key fails with `loader_failed`. Both log at `WARN`.
Fix: Send less, or raise the limit with `WithLimits`. A `MaxBodyBytes` below `MaxURLLength` lets ordinary URLs reach it.
Source: go/gosolid/validate.go

## GS904 JSON nested too deeply
Cause: A JSON input passed the nesting limit. `errors.Is(err, gosolid.ErrJSONTooDeep)`.
Fix: Flatten the input, or raise the limit with `WithLimits`.
Source: go/gosolid/validate.go

## GS905 too many views
Cause: One request asked for more views than `Limits.MaxViewsPerRequest`. `errors.Is(err, gosolid.ErrTooManyViews)`.
Fix: Mount fewer named views, or raise the limit with `WithLimits`.
Source: go/gosolid/validate.go

## GS906 bad status code
Cause: `gosolid.Status` got a code outside 400–599. `errors.Is(err, gosolid.ErrBadStatus)`.
Fix: Use a 4xx or 5xx code. Use `Redirect` for 3xx.
Source: go/gosolid/control.go

## GS907 bad input
Cause: A server function input or middleware rule didn't decode into its Go type. `errors.Is(err, gosolid.ErrBadInput)`.
Fix: Match the `call()` input or `meta` rule to the Go struct. `gosolid gen` keeps the TS types in step.
Source: go/gosolid/call.go
