# @lunarhue/create-gosolid

Creates a new [GoSolid](https://github.com/LunarHUE/gosolid) app: a Go server
that renders Solid 2 pages, with one sample Go loader and three routes. It
writes a single app, or a monorepo with the web UI in `apps/web`, a Go API in
`apps/api` and shared components in `packages/ui`. The pages and the API run
in one Go server, or the web server calls an API that runs on its own.

```sh
bun create @lunarhue/gosolid
# or
pnpm create @lunarhue/gosolid
# or
npm create @lunarhue/gosolid
```

Run without a folder on a terminal, it asks for each setting. Given a folder,
it never prompts: anything the flags leave out gets its default.

```
create-gosolid [dir] [--template base|monorepo] [--topology all-in-one|split-api]
               [--pm bun|pnpm|npm] [--no-src] [--module <go-module>]
               [--tailwind] [--air] [--yes] [--force]
```

| Option       | What it does                                                    |
| ------------ | --------------------------------------------------------------- |
| `--template` | `base` (the default) is one app. `monorepo` puts the web UI in `apps/web`, the API in `apps/api` and adds `packages/ui`. |
| `--topology` | `all-in-one` (the default) serves the pages and the API from one Go server on one port. `split-api` has the web server call a separate API at `API_URL`. See [Topologies](#topologies). |
| `--pm`       | The package manager the workspace and scripts are written for. Defaults to the one running the command, or Bun. |
| `--no-src`   | Puts `routes/` in the app folder instead of `src/`. |
| `--module`   | The Go module path in `go.mod`. Defaults to the folder's name.  |
| `--tailwind` | Adds Tailwind CSS 4 through `@tailwindcss/vite`, imported from `routes/layout.tsx`. |
| `--air`      | Runs the standalone API under [air](https://github.com/air-verse/air), which rebuilds it when a `.go` file changes. Only with `--template monorepo --topology split-api`. |
| `--yes`      | Takes the defaults for anything the flags leave out, without asking. |
| `--force`    | Writes into a folder that already has files. Files with the same name are overwritten. |

The folder's name becomes the npm package name, so it must be lowercase
letters, digits, `.`, `_` and `-`. In a monorepo the packages are
`@<name>/web` and `@<name>/ui`. Then:

```sh
cd my-app
go get github.com/lunarhue/gosolid/go@latest
go install github.com/air-verse/air@latest     # with --air
bun install
bun run dev
```

## What it writes

The `base` app:

| File                       | What it is                                                     |
| -------------------------- | -------------------------------------------------------------- |
| `main.go`                  | The server: embeds `dist/`, runs SSR in QuickJS, shuts down on SIGTERM. |
| `app.go`                   | Registers the `site.info` loader the home page reads.          |
| `vite.config.ts`           | The GoSolid plugin, which runs the Go server in dev.           |
| `src/routes/layout.tsx`    | The root layout. It wraps every page and stays mounted across navigations. |
| `src/routes/page.tsx`      | `/`, which loads `site.info` from Go.                          |
| `src/routes/not-found.tsx` | What Go answers 404 with.                                      |

The `monorepo` has one `go.mod`, at its root, and no `go.work`. Its home
page renders a `Card` from `packages/ui`. The UI package ships its
TypeScript source and Vite compiles it, so it has no build step. The
workspace fits the package manager:

| `--pm` | Workspaces                         | `apps/web` depends on `@<name>/ui` as |
| ------ | ---------------------------------- | ------------------------------------- |
| `bun`  | `workspaces` in `package.json`     | `workspace:*`                         |
| `pnpm` | `pnpm-workspace.yaml`              | `workspace:*`                         |
| `npm`  | `workspaces` in `package.json`     | `*`, since npm has no `workspace:`    |

## Topologies

| | `all-in-one` (default) | `split-api` |
| --- | --- | --- |
| `base` | One binary: `main.go` serves the pages, `app.go` has the loaders. | The same binary, with an `apiClient` in `app.go` for an API you already run at `API_URL` (default `http://127.0.0.1:8081`). |
| `monorepo` | One binary from `apps/api`: the JSON API under `/api/` and the web UI on every other path, on `:8080`. `apps/web` is `package webui`; `webui.New(backend, opts...)` returns its handler, with `dist/` embedded. `apps/api` passes an in-process backend, so loaders call the API's code without an HTTP hop. | Two binaries. `apps/api` is plain `net/http` on `:8081` with no GoSolid imports, so `CGO_ENABLED=0 go build ./apps/api` works. `apps/web` is `package main` and reads from the API at `API_URL` through an HTTP backend. `bun run dev` runs `go run ./apps/api` beside Vite. |

In every case `bun run dev` is the whole loop: Vite builds the Go server
with GoSolid in it, restarts it when a `.go` file changes and proxies to it.
In a monorepo, `vite.config.ts` points the plugin at the root module with
`go: { dir: "../..", pkg: "./apps/api" }` (all-in-one) or
`pkg: "./apps/web"` (split-api).

With `--tailwind` in a monorepo, `app.css` adds an `@source` for
`packages/ui/src`, so Tailwind finds the class names the shared components use.

## Templates, topologies and add-ons

The templates are real projects in [`templates/`](templates), both
`all-in-one`. In this repo they are workspace members, and CI runs `go vet`,
`vite build` and `tsc` on them. They use `gosolid-app` as the app's name,
`workspace:*` and `catalog:` ranges, and a `replace` in `go.mod` that points
at the repo's `go/`. The build copies them to `dist/templates/` with real
version ranges and without `go.sum`, the `replace` or any `require`, and the CLI renames `gosolid-app`
to the app's name and module path.

`split-api` starts from the same template. The files that differ live in
[`topologies/split-api/<template>/`](topologies/split-api) and replace or
join the template's; small edits, such as `package webui` becoming
`package main`, happen in code.

An add-on changes the files in memory after the template is laid out. It
gets an `AddonContext`: the files, the `TargetLayout` that says where the
app's `package.json`, Vite config, root layout, `app.css`, `go.mod` and API
are, the package manager, the template, the topology and the version
ranges. An add-on that brings files keeps them in
[`addons/<name>/`](addons) and copies them with `addonFiles(name)`: `air`
copies `addons/air/.air.toml` into `apps/api`. An add-on's `unsupported`
says which layouts it can't go in; the prompt leaves it out there and the
command line refuses it. The build copies `topologies/` and `addons/` to
`dist/` next to the templates.

`bun run check:templates` (after `bun run build`) creates one app for each
template, topology and add-on combination that changes the output, side by
side in a temp folder. On each it runs the app's own `typecheck` script
before anything is generated, then `gosolid gen`, `vite build`, `tsc`,
`oxlint`, `go vet`, `go build` and `go test`. It links this checkout's
`node_modules` and `go/`, and downloads only the SDK's Go modules, when the
module cache lacks them. `bun run smoke` installs a few of them from packed
tarballs, the way a user would.

The programmatic API (`createApp`, `templateFiles`, `parseArgs`,
`layoutFor`, `detectPackageManager`) is what the CLI uses.
