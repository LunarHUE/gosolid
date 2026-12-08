# @lunarhue/create-gosolid

## 0.1.6

No changes in this release.

## 0.1.5

No changes in this release.

## 0.1.4

No changes in this release.

## 0.1.3

No changes in this release.

## 0.1.2

No changes in this release.

## 0.1.1

### Patch Changes

- [#117](https://github.com/LunarHUE/gosolid/pull/117) [`d4a6e96`](https://github.com/LunarHUE/gosolid/commit/d4a6e961df138848aeaa1bb02d982601542829aa) Thanks [@tristendillon](https://github.com/tristendillon)! - New apps explain that dev mode needs a `-tags gosolid_dev` build, which `vite` makes, and that a production binary fails at startup when `GOSOLID_DEV` is set.

## 0.1.0

### Minor Changes

- [#99](https://github.com/LunarHUE/gosolid/pull/99) [`962e454`](https://github.com/LunarHUE/gosolid/commit/962e454e83659aa432c8158892a8444cc1fb545c) Thanks [@tristendillon](https://github.com/tristendillon)! - The starter pages export `route = defineRoute({ data, head })`, with a static `head` on `not-found.tsx`.

- [#93](https://github.com/LunarHUE/gosolid/pull/93) [`51f7800`](https://github.com/LunarHUE/gosolid/commit/51f780067c230fc7b66e22df1165cf0b15c1e5b3) Thanks [@tristendillon](https://github.com/tristendillon)! - `create-gosolid` writes from real template projects and takes more settings:
  
  - `--template monorepo` writes the app to `apps/web` and a shared Solid component package to `packages/ui`, which the home page imports as `@<name>/ui`. `base`, one app, is still the default.
  - `--pm bun|pnpm|npm` fits the workspace to the package manager: `workspaces` in `package.json` for Bun and npm, `pnpm-workspace.yaml` for pnpm, and `*` instead of `workspace:*` for npm. It defaults to the one running the command.
  - `--no-src` puts `app.tsx` and `routes/` in the app folder and sets `routesDir: "routes"`.
  - `--tailwind` is now an add-on that edits files through a `TargetLayout`. It no longer adds classes to the starter pages. In a monorepo, `app.css` adds an `@source` for `packages/ui/src`.
  - Run without a folder on a terminal, it asks for each setting with `@clack/prompts`. `--yes` takes the defaults instead.
  
  The templates live in `templates/` as workspace members that CI builds, type-checks and vets, and the build copies them to `dist/templates/` with real version ranges.

- [#91](https://github.com/LunarHUE/gosolid/pull/91) [`b9ec93b`](https://github.com/LunarHUE/gosolid/commit/b9ec93b990b40fc4e3eaeaf9073c9d9e322e782a) Thanks [@tristendillon](https://github.com/tristendillon)! - Add `@lunarhue/create-gosolid`, run as `bun create @lunarhue/gosolid <dir>` or `npx @lunarhue/create-gosolid <dir>`. It writes a runnable app: `main.go` with the embedded build, QuickJS SSR and graceful shutdown, `app.go` with one Go loader, the Vite config, and `layout.tsx`, `page.tsx` and `not-found.tsx` routes. `--tailwind` adds Tailwind CSS 4, `--module` sets the Go module path, and `--force` writes into a folder that has files.

### Patch Changes

- [#100](https://github.com/LunarHUE/gosolid/pull/100) [`90fa277`](https://github.com/LunarHUE/gosolid/commit/90fa277edf41ee689f22f3c4a97ebc3ac11f2157) Thanks [@tristendillon](https://github.com/tristendillon)! - New apps get an `AGENTS.md` that points coding agents at the GoSolid skill and `ERRORS.md` inside `node_modules/@lunarhue/gosolid`.

- [#112](https://github.com/LunarHUE/gosolid/pull/112) [`d1b0a76`](https://github.com/LunarHUE/gosolid/commit/d1b0a76530a22e18eb061637d17aa260a5a05b3c) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` now writes `.gosolid/capabilities.gen.d.ts` by default, beside `routes.gen.d.ts`, and the dev server's `go.gen` does the same whether or not the app has a `src/` folder. Point `tsconfig.json` at `".gosolid/*.d.ts"` instead of `".gosolid/routes.gen.d.ts"`, delete the old `src/capabilities.gen.ts` and drop it from `.gitignore`, since `.gosolid/` is already ignored. New apps from `create-gosolid` start this way, and `--no-src` no longer rewrites the `gosolid gen` command.
