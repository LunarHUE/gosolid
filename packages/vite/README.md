# @lunarhue/solidgo-vite

The Vite 8 plugin for SolidGo apps.

This is an early release. On `buildStart` the plugin scans the routes folder, fails the build if two routes conflict, and writes route types to `.solidgo/`. The dev server rewrites them when you add or remove a route file or folder. Writing `routes.json` and the client and server builds come next.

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

| Option         | Default      | What it sets                                      |
| -------------- | ------------ | ------------------------------------------------- |
| `routesDir`    | `src/routes` | The folder of file routes, relative to the root.  |
| `generatedDir` | `.solidgo`   | Where generated route types go.                   |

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
| `.solidgo/context.gen.d.ts`            | The `InferContext` helper the `$types` files use.                                                      |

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

The package ships ESM only.
