# @lunarhue/solidgo-vite

The Vite 8 plugin for SolidGo apps.

This is a 0.1 skeleton. The plugin registers under the name `lunarhue:solidgo` and resolves its options, and does nothing else yet. The route scanner, `routes.json` output, `.solidgo/routes.gen.d.ts` and the client and server builds come next.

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

The package ships ESM only.
