---
"@lunarhue/create-solidgo": minor
---

Add `@lunarhue/create-solidgo`, run as `bun create @lunarhue/solidgo <dir>` or `npx @lunarhue/create-solidgo <dir>`. It writes a runnable app: `main.go` with the embedded build, QuickJS SSR and graceful shutdown, `app.go` with one Go loader, the Vite config, and `layout.tsx`, `page.tsx` and `not-found.tsx` routes. `--tailwind` adds Tailwind CSS 4 and styles the starter pages, `--module` sets the Go module path, and `--force` writes into a folder that has files. It has no runtime dependencies.
