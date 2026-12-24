---
"@lunarhue/gosolid": patch
---

`useLocation().state` and `.hash` now show in the page after a reload or a cold load. The rendered text, attributes and `<Show>` used to keep the server's empty values, while event handlers saw the real ones. A one-time read during setup or in `onSettled` can see the empty server values. Read the location in JSX, a memo, or the tracked first function of `createEffect` to receive the browser values after hydration. Effects tracking the location can run twice on these loads.
