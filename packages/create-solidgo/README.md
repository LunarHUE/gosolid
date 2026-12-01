# @lunarhue/create-solidgo

Creates a new [SolidGo](https://github.com/LunarHUE/solidgo) app: a Go server
that renders Solid 2 pages, with one sample Go loader and three routes.

```sh
bun create @lunarhue/solidgo my-app
# or
npx @lunarhue/create-solidgo my-app
```

```
create-solidgo <dir> [--module <go-module>] [--tailwind] [--force]
```

| Option       | What it does                                                    |
| ------------ | --------------------------------------------------------------- |
| `--module`   | The Go module path in `go.mod`. Defaults to the folder's name.  |
| `--tailwind` | Adds Tailwind CSS 4 and styles the starter pages with it.       |
| `--force`    | Writes into a folder that already has files. Files with the same name are overwritten. |

The folder's name becomes the npm package name, so it must be lowercase
letters, digits, `.`, `_` and `-`. Then:

```sh
cd my-app
go get github.com/lunarhue/solidgo/go@latest
bun install
bun run dev
```

The app it writes:

| File                       | What it is                                                     |
| -------------------------- | -------------------------------------------------------------- |
| `main.go`                  | The server: embeds `dist/`, runs SSR in QuickJS, shuts down on SIGTERM. |
| `app.go`                   | Registers the `site.info` loader the home page reads.          |
| `vite.config.ts`           | The SolidGo plugin, which runs the Go server in dev.           |
| `src/app.tsx`              | The `<RouterView>` both entries render.                        |
| `src/routes/layout.tsx`    | Wraps every page.                                              |
| `src/routes/page.tsx`      | `/`, which loads `site.info` from Go.                          |
| `src/routes/not-found.tsx` | What Go answers 404 with.                                      |

The package has no runtime dependencies. Its programmatic API (`createApp`,
`templateFiles`, `parseArgs`) is what the CLI uses.
