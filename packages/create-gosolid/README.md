# @lunarhue/create-gosolid

Creates a new [GoSolid](https://github.com/LunarHUE/gosolid) app: a Go server
that renders Solid 2 pages, with one sample Go loader and three routes. It
writes a single app, or a monorepo with the app in `apps/web` and shared
components in `packages/ui`.

```sh
bun create @lunarhue/gosolid
# or
pnpm create @lunarhue/gosolid
# or
npm create @lunarhue/gosolid
```

Run without a folder on a terminal, it asks for each setting. Given a folder,
it never prompts: anything the flags leave out gets its default.

```
create-gosolid [dir] [--template base|monorepo] [--pm bun|pnpm|npm] [--no-src]
               [--module <go-module>] [--tailwind] [--yes] [--force]
```

| Option       | What it does                                                    |
| ------------ | --------------------------------------------------------------- |
| `--template` | `base` (the default) is one app. `monorepo` puts it in `apps/web` and adds `packages/ui`. |
| `--pm`       | The package manager the workspace and scripts are written for. Defaults to the one running the command, or Bun. |
| `--no-src`   | Puts `app.tsx` and `routes/` in the app folder instead of `src/`. |
| `--module`   | The Go module path in `go.mod`. Defaults to the folder's name.  |
| `--tailwind` | Adds Tailwind CSS 4 through `@tailwindcss/vite`, imported from `app.tsx`. |
| `--yes`      | Takes the defaults for anything the flags leave out, without asking. |
| `--force`    | Writes into a folder that already has files. Files with the same name are overwritten. |

The folder's name becomes the npm package name, so it must be lowercase
letters, digits, `.`, `_` and `-`. In a monorepo the packages are
`@<name>/web` and `@<name>/ui`. Then:

```sh
cd my-app
go get github.com/lunarhue/gosolid/go@latest   # in apps/web for a monorepo
bun install
bun run dev
```

## What it writes

The `base` app:

| File                       | What it is                                                     |
| -------------------------- | -------------------------------------------------------------- |
| `main.go`                  | The server: embeds `dist/`, runs SSR in QuickJS, shuts down on SIGTERM. |
| `app.go`                   | Registers the `site.info` loader the home page reads.          |
| `vite.config.ts`           | The GoSolid plugin, which runs the Go server in dev.           |
| `src/app.tsx`              | The `<RouterView>` both entries render.                        |
| `src/routes/layout.tsx`    | Wraps every page.                                              |
| `src/routes/page.tsx`      | `/`, which loads `site.info` from Go.                          |
| `src/routes/not-found.tsx` | What Go answers 404 with.                                      |

The `monorepo` has the same app in `apps/web`, whose home page renders a
`Card` from `packages/ui`. The UI package ships its TypeScript source and
Vite compiles it, so it has no build step. The workspace fits the package
manager:

| `--pm` | Workspaces                         | `apps/web` depends on `@<name>/ui` as |
| ------ | ---------------------------------- | ------------------------------------- |
| `bun`  | `workspaces` in `package.json`     | `workspace:*`                         |
| `pnpm` | `pnpm-workspace.yaml`              | `workspace:*`                         |
| `npm`  | `workspaces` in `package.json`     | `*`, since npm has no `workspace:`    |

With `--tailwind` in a monorepo, `app.css` adds an `@source` for
`packages/ui/src`, so Tailwind finds the class names the shared components use.

## Templates and add-ons

The templates are real projects in [`templates/`](templates). In this repo
they are workspace members, and CI runs `go vet`, `vite build` and `tsc` on
them. They use `gosolid-app` as the app's name, `workspace:*` and `catalog:`
ranges, and a `replace` in `go.mod` that points at the repo's `go/`. The
build copies them to `dist/templates/` with real version ranges and without
the `replace`, and the CLI renames `gosolid-app` to the app's name.

An add-on changes the files in memory after the template is laid out. It
gets an `AddonContext`: the files, the `TargetLayout` that says where the
app's `package.json`, Vite config, `app.tsx` and `app.css` are, the package
manager, the template and the version ranges. `tailwind` is the only one so
far.

The programmatic API (`createApp`, `templateFiles`, `parseArgs`,
`layoutFor`, `detectPackageManager`) is what the CLI uses.
