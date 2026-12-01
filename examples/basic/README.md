# basic

The smallest SolidGo app that uses every V1 piece: one Go binary with its Vite build embedded, Go middleware guarding route groups, a fast loader and a slow one that streams, Valibot search params, a leave guard and `head`. The end-to-end suite in [`e2e/`](../../e2e) runs against this binary.

## Run it

After `bun install` at the repo root:

```sh
cd examples/basic
bun run build:app      # solidgo build: gen, vite build, then go build -o bin/server
bun run start          # runs bin/server on http://127.0.0.1:8080
bun run dev            # solidgo dev: the same app on http://127.0.0.1:5173, rebuilt on change
```

`build` and `dev` build the workspace packages first, since `vite.config.ts` loads the SolidGo plugin from its `dist/`.

In dev, Vite is in front: `solidgo({ goServer: "http://127.0.0.1:8080" })` in `vite.config.ts` makes it proxy every path it doesn't serve itself (pages, `/_data`, the login form) to the Go server `solidgo dev` runs on 8080. Opening 8080 directly still works, since Go proxies Vite's paths the other way.

`bin/server` takes `--addr`, `--build-id` (or `BUILD_ID`; the default is a hash of the embedded build) and `--slow`, how long the metrics loader takes (800ms by default). Pass them after `--`: `bun run start -- --addr 127.0.0.1:9000`.

Sign in as `ada`, an admin, or `bob`, who isn't.

## What's where

| File | What it shows |
| --- | --- |
| `main.go` | `//go:embed all:dist`, the QuickJS runtime, `SOLIDGO_DEV`, and the login form's handler mounted next to the app. |
| `app.go` | The `auth` middleware and the loaders. `solidgo gen` reads it to write `src/capabilities.gen.ts`. |
| `src/routes/layout.tsx` | Runs `auth` with `session: "optional"` for every page, so the header knows who is signed in. |
| `src/routes/(public)/` | `/` with a fast loader and a `head` export, and `/login`. |
| `src/routes/(authed)/layout.tsx` | `session: "required"`: a cold load without a session gets a 302 to `/login`, an SPA navigation a redirect frame. |
| `src/routes/(authed)/admin/page.tsx` | `session: "admin"`: bob gets 403, as a response on a cold load and as a status frame on an SPA navigation. |
| `src/routes/(authed)/machines/page.tsx` | A Valibot `search` schema for `?status=` and a `useSearchParam("q")` filter. |
| `src/routes/(authed)/machines/[id]/page.tsx` | A fast loader the shell waits for and a slow one inside `<Loading>`, which streams after the shell. |
| `src/routes/(authed)/settings/page.tsx` | `guardLeave` while the form has unsaved changes. |
| `src/entry-server.tsx` | `__render`: starts the route's loaders, hands them to `cache.stream` and renders with `renderToStream`. |
| `src/entry-client.tsx` | Hydrates `#app`, with the build ID for the `/_data` skew check and the scroll manager. |
| `src/routes.ts` | The client route table, written by hand. |

## Gaps it works around

- The Vite plugin doesn't generate a client route table, so `src/routes.ts` lists the routes, their Go patterns and their layouts by hand, and both entries load the current route's modules before rendering.
- `/_data` doesn't send middleware context, so after an SPA navigation `props.context` is still the one the cold load rendered with. The root layout runs `auth` on every page so that context always holds the viewer, and signing in or out is a full page load.
