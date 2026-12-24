# basic

The smallest GoSolid app that uses every V1 piece: one Go binary with its Vite build embedded, Go middleware guarding route groups, a fast loader and a slow one that streams, Valibot search params, a leave guard and `head`. The end-to-end suite in [`e2e/`](../../e2e) runs against this binary.

## Run it

After `bun install` at the repo root:

```sh
cd examples/basic
bun run build:app      # gosolid gen, vite build, then go build -o bin/server
bun run start          # runs bin/server on http://127.0.0.1:8080
bun run dev            # vite: the same app on http://127.0.0.1:5173, with Go rebuilt on change
```

`build` and `dev` build the workspace packages first, since `vite.config.ts` loads the GoSolid plugin from its `dist/`.

In dev, Vite is in front: `gosolid({ go: { addr, args } })` in `vite.config.ts` makes it build and run the Go server on 8080 and proxy every path it doesn't serve itself (pages, `/_data`, the login form) to it. Opening 8080 directly still works, since Go proxies Vite's paths the other way.

`bin/server` takes `--addr`, `--build-id` (or `BUILD_ID`; the default is a hash of the embedded build) and `--slow`, how long the metrics loader takes (800ms by default). `--rewrite from=to` adds a `WithRewrite` rule, as does `REWRITES`. Pass them after `--`: `bun run start -- --addr 127.0.0.1:9000`.

Sign in as `ada`, an admin, or `bob`, who isn't.

## What's where

| File | What it shows |
| --- | --- |
| `main.go` | `//go:embed all:dist` passed to `WithDist`, the QuickJS runtime factory, `GOSOLID_DEV`, the logger, and the login form's handler mounted next to the app. |
| `app.go` | The `auth` and `audit` middlewares and the loaders. `gosolid gen` reads it to write `.gosolid/capabilities.gen.d.ts`. |
| `src/routes/layout.tsx` | The root layout. It runs `auth` with `session: "optional"` for every page, so the header knows who is signed in. Without a `Document` export it gets the default `<html>`, and the app hydrates inside `#app`. |
| `src/routes/(public)/` | `/` with a fast loader and a `head` that reads it, and `/login`. |
| `src/routes/(public)/about/page.tsx` | A Solid `lazy()` component, rendered on the server from a chunk of its own. |
| `src/routes/(authed)/layout.tsx` | `session: "required"`: a cold load without a session gets a 302 to `/login`, an SPA navigation a redirect frame. `useViewStatus()` swaps the page for a message when an SPA navigation to `/admin` gets 403. |
| `src/routes/(authed)/admin/layout.tsx` | `audit`, which reads the viewer `auth` found. Go runs middlewares from the root layout to the page, so it runs after `auth` though its name sorts first. |
| `src/routes/(authed)/admin/page.tsx` | `session: "admin"`: bob gets 403, as a response on a cold load and as a status frame on an SPA navigation. |
| `src/routes/(authed)/machines/page.tsx` | A Valibot `route.search` schema for `?status=` and a `useSearchParam("q")` filter. |
| `src/routes/(authed)/machines/[id]/page.tsx` | A fast loader the shell waits for and a slow one inside `<Loading>`, which streams after the shell. |
| `src/routes/(authed)/settings/page.tsx` | `useBeforeLeave` while the form has unsaved changes. |
| `src/routes/not-found.tsx` | The page Go answers 404 with when no route matches. |

There is no route table, entry file or document here: the plugin generates `virtual:gosolid/routes` and both entries, and `vite build` writes hashed chunks under `/_client/` with `<link rel="modulepreload">` tags for them.
