---
"@lunarhue/create-gosolid": minor
---

`create-gosolid` writes from real template projects and takes more settings:

- `--template monorepo` writes the app to `apps/web` and a shared Solid component package to `packages/ui`, which the home page imports as `@<name>/ui`. `base`, one app, is still the default.
- `--pm bun|pnpm|npm` fits the workspace to the package manager: `workspaces` in `package.json` for Bun and npm, `pnpm-workspace.yaml` for pnpm, and `*` instead of `workspace:*` for npm. It defaults to the one running the command.
- `--no-src` puts `app.tsx` and `routes/` in the app folder and sets `routesDir: "routes"`.
- `--tailwind` is now an add-on that edits files through a `TargetLayout`. It no longer adds classes to the starter pages. In a monorepo, `app.css` adds an `@source` for `packages/ui/src`.
- Run without a folder on a terminal, it asks for each setting with `@clack/prompts`. `--yes` takes the defaults instead.

The templates live in `templates/` as workspace members that CI builds, type-checks and vets, and the build copies them to `dist/templates/` with real version ranges.
