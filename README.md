# SolidGo

A Solid 2.0 framework where one Go binary is the whole server. Go handles
HTTP, auth, data loading and asset serving. An embedded quickjs-ng engine
renders Solid 2.0 to HTML and streams it to the browser. There is no Node or
Bun process in production.

- **Streaming SSR from Go.** The first chunk flushes right away. Each Go loader
  that resolves flushes its HTML fragment and hydration data into the same
  response. The browser hydrates from that data and fetches nothing again.
- **Go capabilities, typed in TypeScript.** You register loaders, middleware
  and protocol adapters in Go. `solidgo gen` writes `capabilities.gen.ts`, so
  a route that asks for `cap("machine.get", { id })` gets Go's input and output
  types. Middleware narrows `props.context` per route group: inside
  `(authed)/`, `props.context.auth.viewer` is a non-null `Viewer`.
- **An SPA after the first load.** Later navigations stay client-side and pull
  route data from Go's `/_data` endpoint as NDJSON. Go runs the same middleware
  chain there, so auth rules live in one place.
- **A composable router.** `<RouterView>` and `ResolveViews` let an app stack
  extra views, such as peek drawers, over the page without core knowing about
  them. Plain Solid `useContext` works in every view.

[docs/SPEC.md](docs/SPEC.md) is the full V1 design.

## Pre-release status

Nothing is on npm or tagged yet. The Go SDK, codegen, Vite plugin, router and
three example apps all work end to end, and CI runs them, but the API can
still change before 0.1. Server actions and mutations wait for v2. V8-isolate
platforms such as Cloudflare Workers are out of scope: SolidGo targets Linux
binaries and containers.

## Quickstart

`create-solidgo` writes a runnable app with one Go loader and three routes.
Run it without a folder to pick the package manager, a single app or a
monorepo, and add-ons such as Tailwind CSS 4.

```sh
bun create @lunarhue/solidgo my-app   # or: npx @lunarhue/create-solidgo my-app
cd my-app
go get github.com/lunarhue/solidgo/go@latest
bun install
bun run dev
```

Until the first release, copy [examples/basic](examples/basic) out of a
checkout instead. The pieces an app needs:

```sh
go get github.com/lunarhue/solidgo/go
bun add @lunarhue/solidgo @solidjs/web solid-js
bun add -d @lunarhue/solidgo-vite @solidjs/vite-plugin vite
```

`vite.config.ts` is the only config file. With the `go` option, `vite` runs
`solidgo gen`, builds and starts the Go server with `SOLIDGO_DEV` pointing back
at Vite, rebuilds it when a `.go` file changes, and proxies pages, `/_data` and
your own routes to it. Open Vite's port.

```ts
// vite.config.ts
import solid from "@solidjs/vite-plugin";
import { solidgo } from "@lunarhue/solidgo-vite";
import { defineConfig } from "vite";

const addr = "127.0.0.1:8080";

export default defineConfig({
  plugins: [solidgo({ go: { addr, args: ["--addr", addr] } }), solid({ ssr: true })],
});
```

The Go side embeds the Vite build, registers capabilities, and serves the app.
`*solidgo.App` is an `http.Handler`.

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

	"github.com/lunarhue/solidgo/go/engine/quickjs"
	"github.com/lunarhue/solidgo/go/solidgo"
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

	app, err := solidgo.New(
		solidgo.WithDist(dist),
		// `vite` sets SOLIDGO_DEV in dev. Empty in production, where dist is served.
		solidgo.WithDevProxy(os.Getenv("SOLIDGO_DEV")),
		solidgo.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		solidgo.WithLogger(solidgo.LoggerConfig{SetDefault: true}),
	)
	if err != nil {
		log.Fatal(err)
	}

	app.Handle("site.info", solidgo.NewLoaderNoInput(func(context.Context) (SiteInfo, error) {
		return SiteInfo{Name: "Hello from Go"}, nil
	}))

	log.Fatal(http.ListenAndServe(*addr, app))
}
```

A route asks for Go data with `defineRoute` and `cap`. `solidgo gen` typed
`site.info` from the Go registration, and the plugin writes `./$types`.

```tsx
// src/routes/page.tsx
import { cap, defineRoute } from "@lunarhue/solidgo";
import type { PageProps } from "./$types";

export const route = defineRoute({
  data: { site: cap("site.info", {}) },
  head: ({ data }) => ({ title: data.site.data()?.name ?? "Home" }),
});

export default function HomePage(props: PageProps) {
  return <h1>{props.data.site.data()?.name ?? "Loading…"}</h1>;
}
```

Run `vite` for dev. Production is `solidgo gen && vite build && go build`,
which gives one binary with the client, `ssr.js` and `routes.json` inside.

To run Go yourself, under Delve or `air`, set `go.external` or
`SOLIDGO_GO_SERVER=http://127.0.0.1:8080`. Vite then proxies to that server
and still runs codegen, but doesn't build or start Go. The Go CLI has one
command, `solidgo gen`, which writes `src/capabilities.gen.ts` from the
package's registrations. It takes `--dir`, `--pkg`, `--out` and `--watch`, and
reads no config file.

## For AI agents

`@lunarhue/solidgo` ships an [Agent Skill](https://agentskills.io) and the error catalog, so a coding agent in your app can read them from `node_modules`:

- `node_modules/@lunarhue/solidgo/skills/solidgo/SKILL.md` says how the pieces fit and where each source of truth lives.
- `node_modules/@lunarhue/solidgo/ERRORS.md` explains every `solidgo[SGnnn]:` error code, with its cause, fix and source file.

Apps from `create-solidgo` have an `AGENTS.md` that points at both. To install the skill into an agent's skill folder instead, run `npx skills add LunarHUE/solidgo`.

## Examples

| Example | What it shows |
| --- | --- |
| [examples/basic](examples/basic) | Public and signed-in route groups, Go auth middleware, fast and slow streaming loaders, search params, a leave guard and `head`. The `e2e/` suite runs against its binary. |
| [examples/tailwind](examples/tailwind) | Tailwind CSS v4 through `@tailwindcss/vite`, styled on first paint in dev and production. |
| [examples/peek-graphql](examples/peek-graphql) | Detail pages in stacked peek drawers kept in `?p=`, a GraphQL capability adapter, and a backend that runs in process or behind an HTTP API. |

## Packages

| Package | Path | What it is for |
| --- | --- | --- |
| `github.com/lunarhue/solidgo/go` | `go/` | Go server SDK, codegen, the `solidgo gen` CLI and the quickjs-ng engine. Tagged `go/v0.x.y`. |
| `@lunarhue/solidgo` | `packages/router/` | Solid 2.0 client router and authoring API. ESM only. |
| `@lunarhue/solidgo-vite` | `packages/vite/` | Vite plugin: route scanning, typegen and the SSR and client builds. ESM only. |
| `@lunarhue/create-solidgo` | `packages/create-solidgo/` | `bun create @lunarhue/solidgo`: scaffolds a new app or monorepo. |

## Repo layout

```text
go/          Go module: SDK, codegen, CLI, quickjs-ng engine
packages/    Published npm packages
contract/    routes.json and /_data fixtures that go test and vitest both read
examples/    Example apps, each with its own go.mod
e2e/         Playwright suite against compiled Go binaries
scripts/     Repo tooling (pack, consumer types, docs-only, changeset check)
docs/        Design docs
skills/      Agent Skill shipped in @lunarhue/solidgo
ERRORS.md    The solidgo[SGnnn] error catalog, also shipped in @lunarhue/solidgo
```

## Repo scripts

`nix develop` gives you Go, gcc, golangci-lint, Bun and Node. Run TypeScript
scripts from the repo root with `bun run <script>`:

- `typecheck` runs `tsc` over the root configs and every package.
- `lint` runs oxlint with type-aware rules.
- `test` runs the Vitest unit tests and the `*.test-d.ts` type tests.
- `build` writes ESM and `.d.ts` files to each package's `dist`.
- `check:package` runs `publint` and `arethetypeswrong` on each packed
  package. Needs `build`.
- `check:skills` checks that every `SGnnn` code in source has an entry in
  `ERRORS.md` and the other way round, and validates `skills/*/SKILL.md`.
- `check:consumer-types` typechecks the packed packages from a consumer's
  point of view. Needs `build`.
- `size` checks each entry against its `size-limit`. Needs `build`.
- `e2e` builds `examples/basic` and runs the Playwright suite against its
  binary. Needs `build` and `bunx playwright install chromium`.
- `changeset` adds a changeset. `version`, `release:pack` and `release` are for
  maintainers.

Go commands run inside `go/`:

```sh
cd go
go test -race ./...
go vet ./...
golangci-lint run ./...
```

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the checks, changesets, Go
tags and releases. Report security issues as [SECURITY.md](SECURITY.md) says.

## License

[MIT](LICENSE)
