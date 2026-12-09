# gosolid-app

A [GoSolid](https://github.com/LunarHUE/gosolid) monorepo: a Go server that
renders Solid 2 pages in `apps/web`, and shared Solid components in
`packages/ui`.

## Develop

```sh
cd apps/web && go get github.com/lunarhue/gosolid/go@latest && cd ../..
bun install
bun run dev
```

`bun run dev` starts Vite in `apps/web`, which builds and runs the Go server
and rebuilds it when a `.go` file changes. Open the URL Vite prints.

- `apps/web/app.go` registers the Go loaders pages read with `cap()`.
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

`bun run build` writes `apps/web/bin/server`, a single binary with the
frontend embedded. It needs no Node or Bun at runtime.
