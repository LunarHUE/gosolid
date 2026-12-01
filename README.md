# SolidGo

A Solid 2.0 framework where one Go binary is the whole server. Go handles
HTTP, auth, data loading and asset serving. An embedded quickjs-ng engine
renders Solid 2.0 to HTML and streams it to the browser. There is no Node or
Bun process in production.

- **Streaming SSR from Go.** The first chunk flushes right away. Each Go loader
  that resolves flushes its HTML fragment and hydration data into the same
  response. The browser hydrates from that data and fetches nothing again.
- **Go capabilities, typed in TypeScript.** You register loaders, middleware
  and protocol adapters in Go. `go generate` writes `capabilities.gen.ts`, so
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

## Dev loop

`vite.config.ts` is the only config file and `vite` is the only dev command.
Give the plugin a `go` option and the Vite dev server runs `solidgo gen`,
builds your Go package, starts it with `SOLIDGO_DEV` pointing back at Vite,
and rebuilds it when a `.go` file changes. Open Vite's port: it proxies pages,
`/_data` and your own routes to Go.

```ts
// vite.config.ts
export default defineConfig({
  plugins: [solidgo({ go: { pkg: "./cmd/web", args: ["--addr", "127.0.0.1:8080"] } })],
});
```

To run Go yourself, under Delve or `air`, set `go.external` or
`SOLIDGO_GO_SERVER=http://127.0.0.1:8080`. Vite then proxies to that server
and still runs codegen, but doesn't build or start Go.

The Go CLI is one command, `solidgo gen`, which writes
`src/capabilities.gen.ts` from the package's registrations. It takes `--dir`,
`--pkg`, `--out` and `--watch`, and reads no config file. Production is
`solidgo gen && vite build && go build`.

## Spike numbers

The design comes out of a spike that passed `go test -race` and 36 headless
Chromium checks. On that spike:

| Measure | Result |
| --- | --- |
| Stripped Go binary | 8.47 MB |
| Warm SSR render of `/` | ~1.8 ms on one core, ~0.255 ms/op across 8 CPUs |
| JS heap per engine | ~855 KB, ~15-20 MB Go RSS in total |
| Incremental Go rebuild | ~2.2 s |
| Client bundle | 74 KB minified, 28.5 KB gzipped |

These are spike figures. The framework will publish its own once it runs end
to end.

## Status

Pre-release. Nothing is on npm or tagged yet, and the API will change.
The V1 plan, in order:

1. Core Go SDK and the Go to TypeScript codegen.
2. The Vite plugin and route typegen.
3. The client router.
4. Reference adapters: GraphQL, a peek example app and container packaging.

Server actions and mutations wait for v2. V8-isolate platforms such as
Cloudflare Workers are out of scope. SolidGo targets Linux binaries and
containers.

## Packages

| Package | Path | What it is for |
| --- | --- | --- |
| `github.com/lunarhue/solidgo/go` | `go/` | Go server SDK, codegen, the `solidgo gen` CLI and the quickjs-ng engine. Tagged `go/v0.x.y`. |
| `@lunarhue/solidgo` | `packages/router/` | Solid 2.0 client router and authoring API. ESM only. |
| `@lunarhue/solidgo-vite` | `packages/vite/` | Vite plugin: route scanning, typegen and the SSR and client builds. ESM only. |

## Repo layout

```text
go/          Go module: SDK, codegen, CLI, quickjs-ng engine
packages/    Published npm packages
contract/    routes.json and /_data fixtures that go test and vitest both read
examples/    Example apps, each with its own go.mod
e2e/         Playwright suite against compiled Go binaries
scripts/     Repo tooling (pack, consumer types, docs-only, changeset check)
docs/        Design docs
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
