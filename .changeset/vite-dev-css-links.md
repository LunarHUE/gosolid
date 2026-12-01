---
"@lunarhue/solidgo-vite": patch
---

Dev pages no longer flash unstyled on a full reload. `virtual:solidgo/assets` in the dev `ssr.js` lists every stylesheet the browser will load as `<path>?direct`, for the entry and for each route, read from the bundle's module graph, so even the first request before any browser has loaded the client entry gets them. `?inline`, `?raw` and `?url` imports, and stylesheets that only server-only modules import, are left out, as in a production build. The client entry imports the new `virtual:solidgo/dev-styles` in dev, which removes each `?direct` link once Vite injects its own `<style>` for that file, so CSS hot updates aren't hidden under a stale copy. Builds don't include it.

`devAssets()` takes the stylesheets as a second argument, `entryClientModule()` takes a list of dev imports instead of the dev console id, and `devStyles()`, `devStyleUrl()`, `installDevStyles()`, `devStylesModule()` and `DEV_STYLES_ID` are exported.
