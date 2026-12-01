# @lunarhue/solidgo-vite

The Vite 8 plugin for SolidGo apps.

This is an early release. On `buildStart` the plugin scans the routes folder and fails the build if two routes conflict. Writing `routes.json`, `.solidgo/routes.gen.d.ts` and the client and server builds come next.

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

`scanRoutes` and `buildRouteManifest` are exported for tools that need the route table without a Vite build:

```ts
import { buildRouteManifest, scanRoutes, serializeRouteManifest } from "@lunarhue/solidgo-vite";

const manifest = buildRouteManifest(scanRoutes("src/routes"), (module) => loaded.get(module));
writeFileSync("dist/routes.json", serializeRouteManifest(manifest));
```

The second argument returns a page's or layout's `meta` and `data` exports. A route's `meta` merges its layouts' `meta`, outermost first, then its own.

The package ships ESM only.
