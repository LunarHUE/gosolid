# GoSolid

A Solid 2.0 framework where one Go binary is the whole server. Go handles
HTTP, auth, data loading and asset serving. An embedded quickjs-ng engine
renders Solid 2.0 to HTML and streams it to the browser. There is no Node or
Bun process in production.

- **Streaming SSR from Go.** The first chunk flushes right away. Each Go loader
  that resolves flushes its HTML fragment and hydration data into the same
  response. The browser hydrates from that data and fetches nothing again.
- **Go capabilities, typed in TypeScript.** You register loaders, middleware
  and protocol adapters in Go. `gosolid gen` writes `capabilities.gen.d.ts`, so
  a route that asks for `cap("machine.get", { id })` gets Go's input and output
  types. Middleware narrows `props.context` per route group: inside
  `(authed)/`, `props.context.auth.viewer` is a non-null `Viewer`.
- **An SPA after the first load.** Later navigations stay client-side and pull
  route data from Go's `/_data` endpoint as NDJSON. Go runs the same middleware
  chain there, so auth rules live in one place.
- **A composable router.** `<RouterView>` and `ResolveViews` let an app stack
  extra views, such as peek drawers, over the page without core knowing about
  them. Plain Solid `useContext` works in every view.

[docs/SPEC.md](docs/SPEC.md) is the full V1 design. See [ROADMAP.md](ROADMAP.md) for the milestone plan to `1.0.0`.

## Status

**Public alpha (`0.1.x`).** The npm packages (`@lunarhue/gosolid`,
`@lunarhue/gosolid-vite`, `@lunarhue/create-gosolid`, `@lunarhue/gosolid-cli`),
the Go module (`github.com/lunarhue/gosolid/go`), Nix flake and GitHub Release
CLI binaries are published and tested end to end in CI. APIs may still change
before the `0.7.0` API freeze — see [ROADMAP.md](ROADMAP.md) for upcoming
milestones. Server actions and mutations wait for v2. V8-isolate platforms such
as Cloudflare Workers are out of scope: GoSolid targets Linux binaries and
containers.

## Quickstart

`create-gosolid` writes a runnable app with one Go loader and three routes.
Run it without a folder to pick the package manager, a single app or a
monorepo, one Go server or a web server with a separate API
(`--topology split-api`), and add-ons such as Tailwind CSS 4.

```sh
bun create @lunarhue/gosolid my-app   # or: npx @lunarhue/create-gosolid my-app
cd my-app
go get github.com/lunarhue/gosolid/go@latest
bun install
bun run dev
```

To add GoSolid to an existing project, install the Go module and npm packages:

```sh
go get github.com/lunarhue/gosolid/go@latest
bun add @lunarhue/gosolid @solidjs/web solid-js
bun add -d @lunarhue/gosolid-vite @solidjs/vite-plugin vite
```

`vite.config.ts` is the only config file. With the `go` option, `vite` runs
`gosolid gen`, builds and starts the Go server with `GOSOLID_DEV` pointing back
at Vite, rebuilds it when a `.go` file changes, and proxies pages, `/_data` and
your own routes to it. Open Vite's port.

```ts
// vite.config.ts
import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

export default defineConfig({
  plugins: [gosolid({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })],
});
```

The Go side embeds the Vite build, registers capabilities, and serves the app.
`*gosolid.App` is an `http.Handler`.

```go
// main.go
package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

// A fresh checkout needs a dist/.gitkeep so this builds before `vite build` runs.
//
//go:embed all:dist
var dist embed.FS

type SiteInfo struct {
	Name string `json:"name"`
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8080", "address to listen on")
	flag.Parse()

	app, err := gosolid.New(
		gosolid.WithDist(dist),
		// `vite` sets GOSOLID_DEV in dev. Empty in production, where dist is served.
		gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithLogger(gosolid.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		log.Fatal(err)
	}

	app.Handle("site.info", gosolid.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "Hello from Go"}, nil
	}))

	log.Fatal(http.ListenAndServe(*addr, app))
}
```

A route asks for Go data with `defineRoute` and `cap`. `gosolid gen` typed
`site.info` from the Go registration, and the plugin writes `./$types`.

```tsx
// src/routes/page.tsx
import { cap, defineRoute } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";

export const route = defineRoute({
  data: { site: cap("site.info", {}) },
  head: ({ data }) => ({ title: data.site.data()?.name ?? "Home" }),
});

export default function HomePage(props: PageProps) {
  return <h1>{props.data.site.data()?.name ?? "Loading…"}</h1>;
}
```

Run `vite` for dev — the plugin builds the dev server with `-tags=gosolid_dev`
(plain `go build` compiles the dev proxy out of production binaries completely).
Production is `gosolid gen && vite build && go build`, which gives one binary
with the client, minified `ssr.js` and `routes.json` inside.

To run Go yourself (under Delve, `air`, or a custom dev orchestrator), build
with `-tags=gosolid_dev` and set `go.external` or
`GOSOLID_GO_SERVER=http://127.0.0.1:8080`. Vite then proxies to that server
without building or starting Go; set `go.gen: false` to own codegen yourself,
or `go.gen: { pkg: "./webui" }` to point `gosolid gen` at a sub-package. The
Go CLI provides `gosolid gen` (which writes `.gosolid/capabilities.gen.d.ts`
with `--dir`, `--pkg`, `--out` and `--watch`), `gosolid stop` (which stops a
dev server Vite left running, as `.gosolid/tmp/server.pid` records it, and
leaves the PID alone if it now runs another program) and `gosolid version`.

`gosolid gen --watch` polls the `.go` files under `--dir`, apart from
`*_test.go`. It skips folders named `.git`, `node_modules`, `.gosolid` or
`dist` at any depth, even if your package imports Go code from them, and
doesn't follow symlinks. After editing a package in a skipped folder, run
`gosolid gen` again. `vite` with the `go` option does watch those packages.

### Generated types

**Nil slices and maps.** `encoding/json` writes a nil slice or map as `null`, so
the generated types include it. Fall back in the component, as in
`<For each={site.machines ?? []}>`, or return an empty slice from Go, which still
has the `| null` type.

| Go field | TypeScript | Nil | Empty |
| --- | --- | --- | --- |
| `[]T` | `T[] \| null` | `null` | `[]` |
| `map[string]T` | `Record<string, T> \| null` | `null` | `{}` |
| `[]T` with `omitempty` | optional `T[] \| null` | left out | left out |
| `[]T` with `omitzero` | optional `T[] \| null` | left out | `[]` |

**String unions.** Go constants don't become a union on their own. A named string
type is `string` in TypeScript until the field has a `gosolid` tag, which works
on loader inputs, loader outputs and middleware rules:

```go
type Machine struct {
	Status Status `json:"status" gosolid:"enum=open|closed"` // "open" | "closed"
}
```

The tag changes only the types. Go doesn't check values against it, so a loader
can still send `"paused"` and a hand-written request can still ask for it. It
goes on a single string field. `[]Status` and `*Status` fail `gosolid gen` with
`gosolid enum applies only to string fields`.

### Errors in `error.tsx`

`props.error` is `unknown`, because a component can throw anything. Narrow it
before you read a loader's error code:

```tsx
import { DataLoadError } from "@lunarhue/gosolid/data";
import type { ErrorProps } from "./$types";

export default function ErrorPage(props: ErrorProps) {
  return <p>{props.error instanceof DataLoadError ? props.error.code : "Something went wrong."}</p>;
}
```

A failed loader gives a `DataLoadError` everywhere. When a component throws while
rendering, `props.error` is the thrown value in dev and on client navigations. On
a production cold load it is `Error("Internal Server Error")` instead, so the
original message doesn't reach the browser.

### Middleware

Auth, tenant and similar checks are Go middleware. Build one with
`gosolid.NewMiddleware` and register it under a name with `app.Use`:

```go
auth := gosolid.NewMiddleware(func(ctx context.Context, r *http.Request, rule AuthRule) (*Session, AuthCtx, error) {
	sess, err := sessions.Lookup(r)
	if err != nil && rule.Session == "required" {
		return nil, AuthCtx{}, gosolid.Redirect("/login?next=" + url.QueryEscape(r.URL.RequestURI()))
	}
	if err != nil {
		return nil, AuthCtx{}, nil
	}
	return sess, AuthCtx{Viewer: sess.Viewer}, nil
})
app.Use("auth", auth)
```

A route or layout opts in through `meta: { auth: { session: "required" } }`.
Loaders read the `*Session` with `auth.FromContext(ctx)`, and the page gets the
`AuthCtx` as `props.context.auth`.

The same middleware runs on cold loads and on `/_data`. On `/_data`, `r.URL` and
`r.RequestURI` hold the page's URL, not `/_data?path=...`, so the redirect above
works for both. Browsers send `Sec-Fetch-Dest: document` when they load a page
and `empty` when the router fetches `/_data`. Other clients can send anything or
leave the header out, so don't base an access check on it.

What a stopped request gets depends on how it arrived:

| Middleware returns | Cold load | Client navigation |
| --- | --- | --- |
| `gosolid.Status(403)` | 403 with the plain-text body `Forbidden` | the view's `status` component or `useViewStatus()` |
| `gosolid.Redirect(path)` | 302 | the router goes to `path` |

On a cold load Go answers before QuickJS runs, so no layout, `error.tsx` or
status view renders. That covers every view `ResolveViews` returns. If the
middleware of a drawer's route answers 403, the whole page is a 403. A failed
loader in the drawer leaves the page and its status alone.

### Calling Go from SSR

Loaders cover route data. For helpers the render itself needs, such as
markdown or syntax highlighting, add a `quickjs.Extension`. Its methods are
plain Go functions, and its prelude decides what the bundle sees:

```go
markdown := quickjs.DefineExtension("markdown", func(ext *quickjs.Ext) error {
	quickjs.HandleSync(ext, "render", func(ctx context.Context, src string) (string, error) {
		return renderMarkdown(src), nil
	})
	ext.Prelude(`host.defineGlobal("markdown", { render: (s) => host.callSync("render", s) });`)
	return nil
})

quickjs.Factory(quickjs.Config{Extensions: []quickjs.Extension{markdown}})
```

`HandleAsync` methods return a Promise and run on their own goroutine.
`HandleSyncRaw` and `HandleAsyncRaw` pass bytes with no JSON step. Every call
gets the render's context and counts against `quickjs.Limits`
(`MaxHostCallsPerRender`, `MaxHostCallBytes`). A prelude runs before the
sandbox is locked, so it can also add methods such as `crypto.subtle.sign` to
`crypto.subtle`. `quickjs.Config.Crypto` swaps the randomness behind
`crypto.getRandomValues` and `crypto.randomUUID`, and can take over
`crypto.subtle.digest`. `quickjs.Config.Clock` sets the time that
`Date.now()`, `new Date()`, `performance.now()` and `performance.timeOrigin`
report, so snapshot tests can pin it:

```go
fixed := time.Date(2025, 1, 2, 3, 4, 5, 0, time.UTC)
quickjs.Config{Clock: quickjs.ClockFunc(func() time.Time { return fixed })}
```

JS `console.*` output reaches `quickjs.Config.Logger` with the render's
`context.Context`, so an `slog.Handler` can attach trace or request IDs.

## Redirects, rewrites and API proxying

`gosolid.New` takes the edge routing too, so dev and production read the same
rules from the Go binary:

```go
app, err := gosolid.New(
	gosolid.WithDist(dist),
	gosolid.WithRedirect("/old-blog/{slug}", "/blog/{slug}", http.StatusMovedPermanently),
	gosolid.WithRedirect("/legacy/{path...}", "https://archive.example.com/{path}", http.StatusPermanentRedirect),
	gosolid.WithProxy("/api", "http://127.0.0.1:8081", gosolid.ProxyConfig{StripPrefix: true}),
	gosolid.WithRewrite("/robots.txt", "/robots-prod.txt"),
)
```

Each request goes through redirects, then proxies, then rewrites, and the first
match in each list wins. A path that fails `ValidatePath` gets 400 before any
rule runs. Patterns use route syntax (`{name}` for one segment, `{name...}` for
the rest), proxies match whole segments (`/api` never matches `/apiv2`), and no
rule touches `/_data` or `/_client/` unless it names them. See
`go doc github.com/lunarhue/gosolid/go/gosolid.WithProxy` and its siblings for
the details.

Client navigations skip the rules. `<Link>` and `navigate()` match the route
table in the browser and ask `/_data`, so a click on `/old-blog/a` shows
whichever route matches it, or `not-found.tsx`. Link to the new path, or use a
plain `<a>` to load the old one from the server. If the old path has a route,
return `gosolid.Redirect` from middleware to cover both page loads and client
navigations. A loader can redirect a page load only before the server sends
the shell. Read its key outside `<Loading>` or in `route.head` to make the shell wait.

A rewrite changes what the server serves but not the browser's URL. That suits
static files. A page also hydrates, and the client router then takes the route,
params and query from the browser's URL. Rewrite a page only when both URLs
match the same route and nothing it renders or loads depends on what differs:

| Rewrite | After hydration |
| --- | --- |
| `/robots.txt` to `/robots-prod.txt` | A static file, so nothing hydrates. |
| `/machines` to `/machines?utm_source=qr` | The same page, if nothing reads `utm_source`. |
| `/machines/m1` to `/machines/m2` | The server sends `m2`, then the browser loads and shows `m1`. |
| `/machines/newest` to `/machines/m40` | The server sends `m40` with a 200, then the browser asks for a machine called `newest` and shows an error or `not-found.tsx`. |

For the last two, use `WithRedirect`, or have the loader resolve `newest`.
`<Link>` hrefs and active state follow the browser's URL once the page has
hydrated. The HTML the server sends has the rewritten path in `<Link to=".">`.

## Files in `public/`

Vite copies `public/` into the build and Go serves it from the site root, so
`public/favicon.ico` answers `/favicon.ico`. Go skips `assets/`, `index.html`,
compressed sidecars and any file or folder whose
name starts with a dot, in dev and in production. That includes `.well-known/`:
`public/.well-known/security.txt` is a 404. Keep the file under a plain name and
rewrite to it:

```go
gosolid.WithRewrite("/.well-known/security.txt", "/security.txt") // public/security.txt
```

The file also answers at `/security.txt`, and its extension sets the
`Content-Type`. Give a file such as `apple-app-site-association` a `.json` name
in `public/`. For a response you build in Go, put a handler for the path on an
`http.ServeMux` around the app.

## Trailing slashes

`gosolid.WithTrailingSlash` picks how page paths end. Set it once in Go. The
server render uses it, and the page carries it to the browser for `href()`,
`<Link>` and client navigation:

```go
gosolid.New(gosolid.WithDist(dist), gosolid.WithTrailingSlash(gosolid.TrailingSlashAlways))
```

| Policy | `GET /machines` | `GET /machines/` | `href("/machines")` |
| --- | --- | --- | --- |
| `TrailingSlashRedirect` (default) | page | 308 to `/machines` | `/machines` |
| `TrailingSlashAlways` | 308 to `/machines/` | page | `/machines/` |
| `TrailingSlashPreserve` | page | page | `/machines` |

Both spellings match the same route with the same params under every policy, and
a redirect keeps the query. `/` never changes, and a path no route matches gets
its 404. Proxied and rewritten requests, static files and `/_data` are never
redirected. Redirect, rewrite and proxy rules see the path as the browser sent
it, so with `TrailingSlashAlways` write a rule for a page's path with the slash.

A redirect rule also turns off the policy's 308 to the path it matches. With
only `WithRedirect("/old", "/new", http.StatusFound)`, `/old` goes to `/new` but
`/old/` still serves the old page with a 200, or a 404 if no route matches it.
To redirect both, register both:

```go
gosolid.WithRedirect("/old", "/new", http.StatusFound),
gosolid.WithRedirect("/old/", "/new", http.StatusFound),
```

Under `TrailingSlashPreserve` each spelling loads and caches its own data, since
middleware sees the path the browser asked for. Set a canonical `<link>` if
search engines should index one of them.

## Installing the gosolid CLI

The Vite plugin runs `gosolid gen` through `go run`, so an app needs nothing
more. To have the binary on hand for scripts, CI or `go generate`, pick one:

```sh
go install github.com/lunarhue/gosolid/go/cmd/gosolid@latest  # Go 1.26
nix run github:LunarHUE/gosolid -- gen                        # or nix profile install github:LunarHUE/gosolid
bun add -d @lunarhue/gosolid-cli && bunx gosolid gen          # npm, prebuilt per platform
```

Each `go/v*` tag also attaches prebuilt archives for Linux, macOS and Windows
on x64 and arm64 to its
[GitHub release](https://github.com/LunarHUE/gosolid/releases), with a
`checksums.txt`. The CLI uses no cgo, so every build is a single static file.
`gosolid version` prints the version it was built from.

`gosolid gen` type-checks against export data from the `go` on `PATH`. When
that `go` is newer than the Go the CLI was built with, it falls back to slower
type-checking from source. To avoid that with Nix, build the CLI with the Go
your flake pins:
`gosolid.packages.${system}.gosolid.override { buildGoModule = pkgs.buildGo127Module; }`.

## Deploying

The server is one cgo binary, since it links quickjs-ng. Build it on the same
libc as the image it runs in (for example, `golang:1.26-bookworm` into
`gcr.io/distroless/cc-debian12:nonroot`):

```dockerfile
# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS node
FROM oven/bun:1.4.2 AS web
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY package.json bun.lock ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile
COPY . .
RUN bun x vite build

FROM golang:1.26-bookworm AS server
WORKDIR /app
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod \
    go mod download
COPY . .
COPY --from=web /app/dist dist
RUN --mount=type=cache,target=/root/.cache/go-build \
    --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=1 go build -trimpath -ldflags "-s -w" -o /out/server .

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --from=server /out/server /app/server
USER nonroot:nonroot
EXPOSE 8080
ENTRYPOINT ["/app/server", "--addr", "0.0.0.0:8080"]
```

Pass `--addr 0.0.0.0:8080` (or your server's equivalent) in a container. The
default `127.0.0.1` is unreachable from outside it.

### Servers built without cgo

A server that must build with `CGO_ENABLED=0`, such as a FIPS build, can render
in a separate worker process instead. The app server uses the pure-Go client in
`go/runtime/ipc`:

```go
ssr, err := ipc.NewClient(ipc.ClientConfig{Socket: "/run/myapp/ssr.sock"})
if err != nil {
	log.Fatal(err)
}
defer ssr.Close()

app, err := gosolid.New(
	gosolid.WithDist(dist),
	gosolid.WithRuntime(ssr),
)
```

`WithRuntime` alone ignores page edits in dev. The worker keeps rendering the
`ssr.js` it started with, so server HTML stays old while the browser gets the new
modules. To render edits, add a `WithRuntimeFactory` in dev builds, which Vite
compiles with `-tags=gosolid_dev`:

```go
// ssr_dev.go
//go:build gosolid_dev

package main

import (
	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func devOptions() []gosolid.Option {
	return []gosolid.Option{gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))}
}
```

```go
// ssr_prod.go
//go:build !gosolid_dev

package main

import "github.com/lunarhue/gosolid/go/gosolid"

func devOptions() []gosolid.Option { return nil }
```

```go
app, err := gosolid.New(append(devOptions(),
	gosolid.WithDist(dist),
	gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")),
	gosolid.WithRuntime(ssr),
)...)
```

With a dev proxy the factory renders pages, and without one `WithRuntime` does.
The dev build needs cgo. The production build never imports QuickJS, so it still
builds with `CGO_ENABLED=0`.

The worker is `go/cmd/gosolid-ssr`, built with cgo, pointed at the same build's
`ssr.js`:

```sh
gosolid-ssr -bundle dist/ssr.js -socket /run/myapp/ssr.sock -socket-mode 0660
```

Loaders still run in the app server: the worker asks for each route's data over
the socket. The worker stops a render after 5 seconds (`-render-timeout`) and the
client after 10 (`ipc.ClientConfig.RenderTimeout`). When the worker's limit
passes first, `Render` returns an error that matches `context.DeadlineExceeded`,
but loaders still running see `context.Canceled` from `ctx.Err()`. Don't take that
to mean the visitor left.

Under systemd, socket activation keeps the socket open while the
worker restarts, so requests in that window wait instead of failing:

```ini
# myapp-ssr.socket
[Socket]
ListenStream=/run/myapp/ssr.sock
SocketMode=0660

# myapp-ssr.service
[Service]
ExecStart=/usr/local/bin/gosolid-ssr -bundle /srv/myapp/ssr.js
```

An app that uses `@lunarhue/gosolid-intl` with two or more locales can pass the
engine's default 32 MiB memory limit and 16 MiB reuse limit. Pages then fail with
a 500, or every render pays for a new engine. Raise both:

```sh
gosolid-ssr -bundle dist/ssr.js -socket /run/myapp/ssr.sock -memory-limit 64MiB -heap-watermark 48MiB
```

To embed the bundle or set up logging yourself, call `worker.Run` from
`go/runtime/ipc/worker` in your own `main`.

## For AI agents

`@lunarhue/gosolid` ships an [Agent Skill](https://agentskills.io) and the error catalog, so a coding agent in your app can read them from `node_modules`:

- `node_modules/@lunarhue/gosolid/skills/gosolid/SKILL.md` says how the pieces fit and where each source of truth lives.
- `node_modules/@lunarhue/gosolid/ERRORS.md` explains every `gosolid[GSnnn]:` error code, with its cause, fix and source file.

Apps from `create-gosolid` have an `AGENTS.md` that points at both. To install the skill into an agent's skill folder instead, run `npx skills add LunarHUE/gosolid`.

## Examples

| Example | What it shows |
| --- | --- |
| [examples/basic](examples/basic) | Public and signed-in route groups, Go auth middleware, fast and slow streaming loaders, search params, a leave guard and `head`. The `e2e/` suite runs against its binary. |
| [examples/tailwind](examples/tailwind) | Tailwind CSS v4 through `@tailwindcss/vite`, styled on first paint in dev and production. |
| [examples/peek-graphql](examples/peek-graphql) | Detail pages in stacked peek drawers kept in `?p=`, a GraphQL capability adapter, and a backend that runs in process or behind an HTTP API. |

## Packages

| Package | Path | What it is for |
| --- | --- | --- |
| `github.com/lunarhue/gosolid/go` | `go/` | Go server SDK, codegen, the `gosolid gen` CLI and the quickjs-ng engine. Tagged `go/v0.x.y`. |
| `@lunarhue/gosolid` | `packages/router/` | Solid 2.0 client router and authoring API. ESM only. |
| `@lunarhue/gosolid-vite` | `packages/vite/` | Vite plugin: route scanning, typegen and the SSR and client builds. ESM only. |
| `@lunarhue/create-gosolid` | `packages/create-gosolid/` | `bun create @lunarhue/gosolid`: scaffolds a new app or monorepo. |
| `@lunarhue/gosolid-cli` | `packages/cli/` | The `gosolid` binary from npm, through one optional dependency per platform. |

## Repo layout

```text
go/          Go module: SDK, codegen, CLI, quickjs-ng engine
packages/    Published npm packages
contract/    routes.json and /_data fixtures that go test and vitest both read
examples/    Example apps, each with its own go.mod
e2e/         Playwright suite against compiled Go binaries
scripts/     Repo tooling (pack, CLI packages, consumer types, docs-only, changeset check)
docs/        Design docs
skills/      Agent Skill shipped in @lunarhue/gosolid
ERRORS.md    The gosolid[GSnnn] error catalog, also shipped in @lunarhue/gosolid
```

## Repo scripts

`nix develop` gives you Go, gcc, golangci-lint, Bun and Node. Run TypeScript
scripts from the repo root with `bun run <script>`:

- `typecheck` runs `tsc` over the root configs and every package.
- `lint` runs oxlint with type-aware rules.
- `test` runs the Vitest unit tests and the `*.test-d.ts` type tests.
- `test:fuzz` runs Go's native fuzz targets under `go/` (also a separate CI lane in `.github/workflows/fuzz.yml`).
- `build` writes ESM and `.d.ts` files to each package's `dist`.
- `check:package` runs `publint` and `arethetypeswrong` on each packed
  package. Needs `build`.
- `check:skills` checks that every `GSnnn` code in source has an entry in
  `ERRORS.md` and the other way round, and validates `skills/*/SKILL.md`.
- `check:consumer-types` typechecks the packed packages from a consumer's
  point of view. Needs `build`.
- `size` checks each entry against its `size-limit`. Needs `build`.
- `e2e` builds `examples/basic` and `examples/tailwind` and runs the Playwright
  suite against their binaries. Needs `build` and `bunx playwright install chromium`.
- `changeset` adds a changeset. `version`, `release:pack`, `release:cli` and
  `release` are for maintainers.

Go commands run inside `go/`:

```sh
cd go
go test -race ./...
go test -tags gosolid_dev -race ./...
go vet ./...
golangci-lint run ./...
```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the checks, changesets, Go
tags and releases. Report security issues as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE)
