---
"@lunarhue/gosolid": minor
---

Handle an expired session the same way on every load a view holds. A `DataRead`'s `retry()`, an `error.tsx` `reset()` and a dev server restart used to drop a `redirect` or `status` frame: the page sat on its loading state. They now follow the redirect and show the status in place of the page, as a navigation and `useRevalidator()` already did. `<RouterProvider>` and `hydrateApp()` take `onRedirect(location, path)`, which replaces the default SPA navigation so an app can show a sign-in dialog or save a draft first, and `hydrateApp()` passes `onStatus(status, path)` through. `DataCacheEntry` gains `watch()`, which reports how each load of the entry ended.
