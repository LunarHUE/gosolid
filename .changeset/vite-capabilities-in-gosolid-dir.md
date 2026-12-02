---
"@lunarhue/gosolid-vite": patch
"@lunarhue/create-gosolid": patch
---

`gosolid gen` now writes `.gosolid/capabilities.gen.d.ts` by default, beside `routes.gen.d.ts`, and the dev server's `go.gen` does the same whether or not the app has a `src/` folder. Point `tsconfig.json` at `".gosolid/*.d.ts"` instead of `".gosolid/routes.gen.d.ts"`, delete the old `src/capabilities.gen.ts` and drop it from `.gitignore`, since `.gosolid/` is already ignored. New apps from `create-gosolid` start this way, and `--no-src` no longer rewrites the `gosolid gen` command.
