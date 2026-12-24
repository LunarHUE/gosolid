---
"@lunarhue/gosolid": patch
---

After a deploy, the full page load that picks up the new build keeps the URL's `#hash` and the query params no loader reads. An `onVersionSkew` handler passed to `createSharedDataCache` gets that whole URL too, instead of the `/_data` path. If the reloaded page still comes from the old build, as behind a cache with stale HTML, its data load fails instead of loading the page over and over. A reload that comes before the page has scrolled to its `#hash` target, such as this one, now ends at the target.

If a deploy interrupts a Back or Forward prompt, the router returns to the displayed page before reloading so its state, hash and neighboring history entries survive.
