# gosolid-app

A [GoSolid](https://github.com/LunarHUE/gosolid) monorepo with one Go
binary: `apps/api` serves a JSON API under `/api/` and the Solid 2 pages from
`apps/web` on the same port. Shared Solid components live in `packages/ui`.

## Develop

```sh
go get github.com/lunarhue/gosolid/go@latest
bun install
bun run dev
```

`bun run dev` starts Vite in `apps/web`, which builds and runs `apps/api`
and rebuilds it when a `.go` file changes. Open the URL Vite prints.

- `apps/api/api.go` holds the API: plain `net/http` handlers with no
  GoSolid imports.
- `apps/api/main.go` mounts the API and the web UI on one mux. Its
  `inProcessBackend` hands the web UI the API's data with a function call.
- `apps/web/app.go` registers the Go loaders pages read with `call()`. They
  get their data from the `Backend` that `webui.New` takes.
- `apps/web/src/routes/` holds the pages: `page.tsx` is `/`, `layout.tsx`
  wraps every page, and `not-found.tsx` answers paths no route matches.
  To change `<html>`, `<head>` or `<body>`, export `function Document`
  from `layout.tsx`. The app hydrates inside the `#app` it is given.
- `packages/ui/src/` holds the components every app imports as
  `@gosolid-app/ui`. Vite compiles them from source.

## Build

```sh
bun run build
bun run start
```

`bun run build` writes `bin/server`, a single binary with the frontend
embedded. It needs no Node or Bun at runtime.

## Type-check

```sh
bun run typecheck
```

It works on a clean checkout, before any build. `.gosolid/` is gitignored, so
the script in `apps/web` first writes the types `tsc` reads, in this order:

1. `gosolid gen` writes the loader types from the Go code.
2. `gosolid-vite types` writes the route types, such as `./$types`.
3. `tsc` checks the app.

`packages/ui` has no generated types, so its script only runs `tsc`.

Run the `go get` and `bun install` steps above first. To run `tsc` on its
own, such as in an editor task, run steps 1 and 2 before it.

## Test

```sh
bun run build && go test ./...
```

`apps/web/ssr_test.go` boots `apps/web/dist/ssr.js` in QuickJS and
smoke-tests every static route against a stub backend.
