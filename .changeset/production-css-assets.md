---
"@lunarhue/gosolid-vite": patch
---

Style production pages the way dev does. A cold load now links the CSS of shared modules before the page's own, in import order, so a page's overrides win. CSS modules and imported assets that only the root layout's `Document` uses are now in the browser build. With `build.cssCodeSplit: false`, every page links the one stylesheet Vite writes.
