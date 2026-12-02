---
"@lunarhue/gosolid-vite": minor
---

`virtual:gosolid/routes` emits `errorLevels` next to `errors`, and the scanner's `ScannedRoute` has it too: for each `error.tsx`, the index into `[...layouts, page]` its boundary wraps. `./$types` exports `ErrorProps` (`error`, `reset`, `params`) for every folder with an `error.tsx`. In dev, each change to a watched source file sends browsers the `gosolid:source-changed` HMR event (`SOURCE_CHANGED_EVENT`). Go's dev mode uses it: when a server render fails under `WithDevProxy`, Go answers 500 with an HTML page that shows the error, its stack and the route, opens Vite's error overlay with click-to-open stack frames, and reloads when a source file changes. Production still answers a plain `500 Internal Server Error` and logs the error on the server only.
