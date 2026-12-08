---
"@lunarhue/gosolid-vite": patch
---

The `go` dev server watches only what the Go server is built from instead of every file under `go.dir`. It runs `go list -deps` on `go.pkg` (and on `go.gen.pkg` when codegen analyzes another package) with the dev build tags, and watches the folder of each package in the main module, a `go.work` module or a local `replace`, each without its subfolders, along with `go.mod`, `go.sum`, `go.work`, `go.work.sum` and the files `//go:embed` covers. The list is refreshed after every rebuild, so new imports are picked up. A `go.mod` at the root of a monorepo no longer makes the dev server crawl `.worktrees/`, docs or unrelated packages, or fail on symlink loops with `ELOOP`. `go.watch` globs skip folders that `go.dir`'s `.gitignore` ignores and never follow symlinks, and can now name a single file.
