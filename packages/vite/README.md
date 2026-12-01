# @lunarhue/solidgo-vite

The Vite 8 plugin for SolidGo apps.

This is an early release. On `buildStart` the plugin scans the routes folder, fails the build if two routes conflict, and writes route types to `.solidgo/`. The dev server rewrites them when you add or remove a route file or folder. When the app has a server entry, `vite build` writes the browser build, the QuickJS server bundle and `routes.json`, and the dev server serves the last two live to Go.

```sh
bun add -D @lunarhue/solidgo-vite vite
```

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { solidgo } from "@lunarhue/solidgo-vite";

export default defineConfig({
  plugins: [solidgo({ routesDir: "src/routes" })],
});
```

| Option         | Default                | What it sets                                     |
| -------------- | ---------------------- | ------------------------------------------------ |
| `routesDir`    | `src/routes`           | The folder of file routes, relative to the root. |
| `generatedDir` | `.solidgo`             | Where generated route types go.                  |
| `outDir`       | `dist`                 | The build output folder.                         |
| `ssrEntry`     | `src/entry-server.tsx` | The server entry, bundled into `ssr.js`.         |
| `clientEntry`  | `src/entry-client.tsx` | The browser entry.                               |
| `codegen`      | off                    | Runs Go codegen from the dev server. See below.  |

## File routes

| File or folder   | What it does                                                                 |
| ---------------- | ---------------------------------------------------------------------------- |
| `page.tsx`       | The page for the folder's path. `src/routes/page.tsx` is `/`.               |
| `layout.tsx`     | Wraps every page in its folder and below.                                    |
| `error.tsx`      | The error view for its folder and below.                                     |
| `not-found.tsx`  | The fallback for paths no route matches. Top level or a top-level group only. |
| `(name)/`        | A route group. It scopes layouts and `meta` and adds nothing to the URL.     |
| `[id]/`          | A param. It becomes `{id}` in the Go pattern.                                |
| `[...path]/`     | A splat that takes the rest of the path. It must be the last segment.        |

Two routes that Go's `net/http` would call conflicting fail the scan, such as `(a)/foo/page.tsx` beside `(b)/foo/page.tsx`, or `machines/[id]` beside `machines/[slug]`.

## Route types

The plugin writes these, and rewrites a file only when its content changes, so `tsc --watch` and editors don't see churn:

| File                                   | What it holds                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `.solidgo/routes.gen.d.ts`             | Every page route in `RouteRegistry`, keyed by id (`"/machines/[id]"`), with its `params` and `search`. |
| `.solidgo/types/<folder>/$types.d.ts`  | `PageProps`, `LayoutProps` or `NotFoundProps` for the files in that folder of `src/routes`.            |
| `.solidgo/context.gen.d.ts`            | `InferContext`, re-exported from `@lunarhue/solidgo`, which the `$types` files use.                    |

A page's `context` has one key per middleware named in the `meta` of the page or any layout above it, typed from `ServerMiddleware`. A page with no `auth` layout above it has no `props.context.auth`, and reading it is a compile error. When a route goes away, its `$types.d.ts` goes too.

Point `tsconfig.json` at them. `rootDirs` lets `./$types` in a route file resolve to the generated file. tsc skips dot-folders when it expands `include`, so name the registry file:

```jsonc
{
  "compilerOptions": {
    "rootDirs": ["src/routes", ".solidgo/types"]
  },
  "include": ["src", ".solidgo/routes.gen.d.ts"]
}
```

```tsx
// src/routes/(authed)/machines/[id]/page.tsx
import type { PageProps } from "./$types";

export default function MachinePage(props: PageProps) {
  return <h1>{props.params.id}</h1>;
}
```

`scanRoutes` and `buildRouteManifest` are exported for tools that need the route table without a Vite build:

```ts
import { buildRouteManifest, scanRoutes, serializeRouteManifest } from "@lunarhue/solidgo-vite";

const manifest = buildRouteManifest(scanRoutes("src/routes"), (module) => loaded.get(module));
writeFileSync("dist/routes.json", serializeRouteManifest(manifest));
```

`generateRouteTypes(scanned, options)` returns the route type files as `{ path, content }` without writing anything, and `writeRouteTypes(root, scanned, options)` writes them the way the plugin does.

The second argument of `buildRouteManifest` returns a page's or layout's `meta` and `data` exports. A route's `meta` merges its layouts' `meta`, outermost first, then its own.

## Builds

When `ssrEntry` exists, `vite build` builds two environments:

| Output                | What it is                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `dist/client/`        | ES modules for the browser, one chunk per dynamic import, with `.vite/manifest.json`.          |
| `dist/ssr.js`         | One IIFE with every dependency inlined, ES2023, for quickjs-ng. It sets `globalThis.__render`. |
| `dist/routes.json`    | The route table Go embeds, with each route's merged `meta` and its `data` descriptors.        |

The server bundle resolves packages with the `worker` condition, which is where Solid keeps its server build. QuickJS has no Node APIs, so an import of a Node built-in such as `node:fs` fails the build. To read `meta` and `data`, the build runs each route module once in a short-lived Vite dev server.

Without a server entry the plugin leaves the build config alone.

## Dev endpoints

Go's dev mode (`SOLIDGO_DEV=http://127.0.0.1:5173`) reads these from the Vite dev server:

| Endpoint                          | What it does                                                                                               |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `GET /__solidgo/routes.json`      | The live route table.                                                                                      |
| `GET /__solidgo/ssr.js`           | The server bundle, built the same way as `dist/ssr.js`. 404 while `ssrEntry` doesn't exist.                |
| `POST /__solidgo/server-ready`    | Sends browsers the `solidgo:server-restarted` HMR event, with `{ timestamp }`, and answers 204.            |

Every change to a file Vite watches, apart from `generatedDir` and `outDir`, starts a new revision. Both GET endpoints send it as `X-SolidGo-SSR-Rev` and as the `ETag`, and answer 304 when `If-None-Match` names the current one. The bundle is built on the first request after a change, not on every save.

## Go codegen

If you run plain `vite` next to your own Go runner instead of `solidgo dev`, the dev server can keep `capabilities.gen.ts` up to date:

```ts
solidgo({ codegen: { command: "solidgo gen", watch: "../**/*.go" } });
```

It runs `command` from the Vite root once at startup and again after a watched file changes. Changes that land together make one run, and a run never starts while another is going. `watch` takes globs (`**`, `*`, `?`, `{a,b}`) or folders, which stand for every `.go` file under them, relative to the Vite root. Both settings are optional: the defaults are `solidgo gen` and `**/*.go`.

The package ships ESM only.
