---
"@lunarhue/gosolid-vite": minor
---

`vite build` now keeps the `.gitkeep` files in `dist/` and `dist/client/`. Emptying the client folder used to delete `dist/client/.gitkeep`, which dirtied `git status` and could leave a fresh clone without the folder Go's `//go:embed all:dist` needs. The new `keepGitkeep(dirs)` plugin does the work: it records each `.gitkeep` when the build starts and writes back any that were deleted once the bundle is written. The client environment uses it for `<outDir>` and its own folder.
