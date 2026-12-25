# gosolid-app

A [GoSolid](https://github.com/LunarHUE/gosolid) app: Solid 2 pages rendered
by one Go binary.

## Develop

```sh
go get github.com/lunarhue/gosolid/go/...@latest
bun install
bun run dev
```

`bun run dev` starts Vite, which builds and runs the Go server and rebuilds
it when a `.go` file changes. Open the URL Vite prints.

- `app.go` registers the Go loaders pages read with `cap()`.
- `src/routes/` holds the pages: `page.tsx` is `/`, `layout.tsx` wraps
  every page, and `not-found.tsx` answers paths no route matches.
  To change `<html>`, `<head>` or `<body>`, export `function Document`
  from `layout.tsx`. The app hydrates inside the `#app` it is given.

## Build

```sh
bun run build
bun run start
```

`bun run build` writes `bin/server`, a single binary with the frontend
embedded. It needs no Node or Bun at runtime.

## Test

```sh
bun run build && go test ./...
```

`ssr_test.go` boots `dist/ssr.js` in QuickJS and smoke-tests every static route.
