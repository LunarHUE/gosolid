---
"@lunarhue/gosolid-vite": patch
---

`routes.json` now lists the `meta` keys of one layout or page alphabetically, after those of the layouts around it. With Go module v0.3.1, layout middlewares run from the root layout to the page whatever their names are. Before, Go ran them all alphabetically.

Upgrading: update the plugin and the Go module together, and rebuild `dist` with the new plugin. The file's format is unchanged, so either half still runs with the other's 0.3.0. But a `dist` built by the 0.3.0 plugin lists the keys of one layout or page in source order, and Go v0.3.1 follows that order on routes with layouts. Ship `routes.json` as the plugin wrote it, because a tool that re-encodes it with sorted keys loses the order.
