# tailwind

A GoSolid app styled with Tailwind CSS v4. The Go binary embeds the Vite build, Tailwind's stylesheet included, and serves it from `/_client/assets/` as immutable. There is no Tailwind config file: `@tailwindcss/vite` compiles `src/app.css`, and the root layout, `src/routes/layout.tsx`, imports it.

## Run it

After `bun install` at the repo root:

```sh
cd examples/tailwind
bun run dev            # vite on http://127.0.0.1:5173, with Go built and run on :8090
bun run build:app      # gosolid gen, vite build, then go build -o bin/server
bun run start          # the single binary on http://127.0.0.1:8090
```

`dev` and `build` build the workspace packages first, since `vite.config.ts` loads the GoSolid plugin from its `dist/`. `bin/server` takes `--addr` and `--slow` (how long the activity loader takes, 600ms by default): `bun run start -- --addr 127.0.0.1:9000`.

The page is styled on the first paint in both modes. A production page links the hashed stylesheet with `<link rel="stylesheet" href="/_client/assets/…css">`. In dev, the server-rendered `<head>` links `/src/app.css?direct`, which Vite answers with the compiled CSS, so a full reload doesn't flash unstyled content. Once the client starts, Vite's own `<style>` replaces that link and hot updates work as usual. `ssr.js` carries no CSS.

## What's where

| File | What it shows |
| --- | --- |
| `vite.config.ts` | `gosolid()`, `solid({ ssr: true })` and `tailwindcss()`. No entry files or route table. |
| `src/app.css` | `@import "tailwindcss"` and a `@theme` block that adds the `brand` colors. |
| `main.go` | `//go:embed all:dist` passed to `WithDist`, `WithDevProxy(os.Getenv("GOSOLID_DEV"))`, the QuickJS runtime factory and the logger. |
| `app.go` | The loaders. `gosolid gen` reads it to write `.gosolid/capabilities.gen.d.ts`. |
| `src/routes/layout.tsx` | The root layout. It imports `app.css`, and its `Document` export sets the `<html>` class around the `#app` the page hydrates in. Layout `route.data`: the workspace name loads with the first page and is kept across navigations. Nav links use `activeClass`. |
| `src/routes/page.tsx` | Summary cards from a Go loader. |
| `src/routes/items/page.tsx` | `query("q")` and `query("status")` in the loader input, so Go does the filtering; a search form that works without JavaScript too. |
| `src/routes/items/[id]/page.tsx` | A fast loader and a slow one inside `<Loading>` that streams after the shell. An unknown id answers 404 with `not-found.tsx`. The slow loader is `optional()`, so its failure shows a message in its own section. |
| `src/components/local-time.tsx` | An import of `local-time.client.tsx`, which the plugin turns into a `clientOnly()` component: the server renders the UTC date and the browser swaps in the viewer's local time. |
| `src/routes/error.tsx`, `src/routes/not-found.tsx` | The error view and the 404 page, both inside the root layout. |

Dark mode follows the system setting through Tailwind's `dark:` variant. [`e2e/specs/tailwind.spec.ts`](../../e2e/specs/tailwind.spec.ts) checks the styles in Chromium against both the binary and the dev server.
