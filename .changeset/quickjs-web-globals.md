---
"@lunarhue/gosolid": minor
"@lunarhue/gosolid-vite": minor
---

Add locked pure-computation Web Platform globals to GoSolid's QuickJS SSR engine (`URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `crypto.getRandomValues`, `crypto.randomUUID`, `Event`, `CustomEvent`, `EventTarget`, `AbortController`, `AbortSignal`, `structuredClone`, `setInterval`, `clearInterval`, `reportError`, stateless `performance`, expanded `console`, and locked native `atob`/`btoa`/`DOMException`/`queueMicrotask`/`WeakRef`/`FinalizationRegistry`). Any polyfills your app previously bundled for these globals are now ignored, and boot-time timers log a warning instead of failing bundle load. Render failures on missing browser, Node, or omitted Web globals now emit actionable `GS820`–`GS822` hints (including Solid 2 `createEffect` / `serverEffect` detection) in both dev and production logs.
