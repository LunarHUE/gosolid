---
"@lunarhue/gosolid-vite": patch
---

- Fix generated layout `$types.d.ts` to import `JSX` from `@solidjs/web` instead of `solid-js` (Solid 2.0 compatibility under `skipLibCheck: false` and type-aware linting).
- Add the `gosolid-vite types` CLI bin (`--routes`, `--out`, `--root`) to generate `.gosolid/` route types without starting Vite.
- Ship ambient virtual module declarations at `@lunarhue/gosolid-vite/client` covering `virtual:gosolid/routes`, `virtual:gosolid/assets`, and other virtual modules.
