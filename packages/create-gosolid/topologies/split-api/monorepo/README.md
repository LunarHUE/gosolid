# gosolid-app

A [GoSolid](https://github.com/LunarHUE/gosolid) monorepo with two Go
servers: `apps/api`, a JSON API on `:8081`, and `apps/web`, which renders
Solid 2 pages on `:8080` and reads its data from the API at `API_URL`.
Shared Solid components live in `packages/ui`.

## Develop

```sh
go get github.com/lunarhue/gosolid/go@latest
bun install
bun run dev
```

`bun run dev` runs the API with `go run ./apps/api` and Vite in
`apps/web` side by side.
Restart it after changing the API.
Vite builds and runs `apps/web` and rebuilds it when one of its `.go` files
changes. Open the URL Vite prints.

- `apps/api/` is plain `net/http` with no GoSolid imports, so
  `CGO_ENABLED=0 go build ./apps/api` works and it deploys on its own.
- `apps/web/backend.go` is the web server's HTTP client for the API. Set
  `API_URL` to point it somewhere other than `http://127.0.0.1:8081`.
- `apps/web/app.go` registers the Go loaders pages read with `call()`.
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

`bun run build` writes `bin/api` and `bin/web`. The web binary has the
frontend embedded and needs no Node or Bun at runtime. `bun run start`
runs both.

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
