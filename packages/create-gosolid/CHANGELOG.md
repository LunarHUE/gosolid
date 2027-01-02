# @lunarhue/create-gosolid

## 0.4.0

### Minor Changes

- [#432](https://github.com/LunarHUE/gosolid/pull/432) [`ba5881a`](https://github.com/LunarHUE/gosolid/commit/ba5881ae1c2c287013e7afd626d94759d4379d3c) Thanks [@tristendillon](https://github.com/tristendillon)! - `cap()` is now `call()`, and the capability names around it are gone. There are no aliases, so rename them when you upgrade, together with the Go module:
  
  - Routes: `cap()` to `call()`, with the same arguments. In `routes.json` a data descriptor's `capability` is now `call`, so rebuild `dist`.
  - Types: `ServerCapabilities` to `ServerCalls`, `CapabilityName`, `CapabilityInput`, `CapabilityOutput`, `CapabilityNeedsInput`, `CapabilityWithoutInput` and `CapabilityRef` to `CallName`, `CallInput`, `CallOutput`, `CallNeedsInput`, `CallWithoutInput` and `CallRef`, and `CapInput` to `CallArg`.
  - Client hooks: `defineClientCapability`, `getClientCapability` and `clearClientCapabilities` to `defineCallHooks`, `getCallHooks` and `clearCallHooks`. `ClientCapabilityHooks`, `ClientCapabilityInput` and `ClientCapabilityOutput` to `CallHooks`, `CallHookInput` and `CallHookOutput`.
  - Codegen: `gosolid gen` writes `.gosolid/server.d.ts`. Delete the old `.gosolid/capabilities.gen.d.ts`, which `tsconfig.json` would otherwise still include.
  - Go: `NewCapability` to `NewRawLoader`, `App.Capabilities` to `App.Calls`, `CapabilityInfo` to `CallInfo`, `Kind` to `FuncKind`, `KindCapability` to `KindRawLoader`, and `ErrUnknownCapability` and `ErrUndeclaredCapability` to `ErrUnknownCall` and `ErrUndeclaredCall`. `*Loader` and `*Capability` are both `*Func` now, which the new `NewFunc` makes. The `Capability` fields of `DataDescriptor`, `ResolvedData` and `LoaderTiming` are `Call`, and log records use the key `call`.

## 0.3.6

### Patch Changes

- [#415](https://github.com/LunarHUE/gosolid/pull/415) [`c88420b`](https://github.com/LunarHUE/gosolid/commit/c88420b3f2b6edf8b09f6095847f02458535ea9e) Thanks [@tristendillon](https://github.com/tristendillon)! - `typecheck` in a new app now passes on a clean checkout. It runs `gosolid gen` and `gosolid-vite types` before `tsc`, so you no longer need to build first, and the app's README explains the order.

## 0.3.5

No changes in this release.

## 0.3.4

### Patch Changes

- [#368](https://github.com/LunarHUE/gosolid/pull/368) [`e166d89`](https://github.com/LunarHUE/gosolid/commit/e166d8911142a1a9994e46389ce548b0a0ab5244) Thanks [@tristendillon](https://github.com/tristendillon)! - New apps declare Go 1.26.0 and leave dependency versions and checksums to the GoSolid release you install. Run `go get github.com/lunarhue/gosolid/go@latest` as before.

## 0.3.3

No changes in this release.

## 0.3.2

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

### Minor Changes

- [#197](https://github.com/LunarHUE/gosolid/pull/197) [`fdbe937`](https://github.com/LunarHUE/gosolid/commit/fdbe9372b588af62e27e7133f1d56394becd32f1) Thanks [@tristendillon](https://github.com/tristendillon)! - A default import of a `*.client.tsx` component, `import Chart from "./Chart.client"`, is now a `clientOnly()` component in modules that run on both sides: it takes an optional `fallback`, has `Chart.preload()`, and stays out of `ssr.js`. In a `*.client` module or the client entry the import stays static, with the same props and `preload()`. Update `@lunarhue/gosolid` and `@lunarhue/gosolid-vite` together. The plugin writes a `*.d.client.ts` file beside each component for its types, so set `"allowArbitraryExtensions": true` in `tsconfig.json` and add `*.d.client.ts` to `.gitignore`. New apps have both. Set `clientBoundaries: false` to keep the old behavior.

## 0.2.4

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

No changes in this release.

## 0.2.1

No changes in this release.

## 0.2.0

### Minor Changes

- [#154](https://github.com/LunarHUE/gosolid/pull/154) [`f525b02`](https://github.com/LunarHUE/gosolid/commit/f525b02f7b7831450b316ac4a88f91938439b80d) Thanks [@tristendillon](https://github.com/tristendillon)! - Add `<ClientOnly>` and `createHydrated()` for inline browser-only JSX, static `GS104` SSR browser-global warnings (`gosolid({ ssrGlobals })`) and dev SSR stack-trace symbolication (`/__gosolid/symbolicate`) in `@lunarhue/gosolid-vite`, and an `ssr_test.go` smoke test using `go/gosolid/gosolidtest` to the `create-gosolid` base template.

- [#165](https://github.com/LunarHUE/gosolid/pull/165) [`3d51a5d`](https://github.com/LunarHUE/gosolid/commit/3d51a5d59e4a090950801dd234d9d8ad83cdd33f) Thanks [@tristendillon](https://github.com/tristendillon)! - Add `--topology all-in-one|split-api` and a "Server topology" prompt. The monorepo template now has one root `go.mod` (no `go.work`) with `apps/api` and `apps/web`: `all-in-one` serves the JSON API and the web UI from `apps/api` on one port through `webui.New(backend, opts...)`, and `split-api` makes `apps/api` a standalone `net/http` server on `:8081` with no GoSolid imports and `apps/web` a web server that reads from it at `API_URL`. `base` with `split-api` gets an `API_URL` client in `app.go`. Add-ons can ship files from `addons/<name>/`, and the new `--air` add-on runs the standalone API under air for live reload.

- [#157](https://github.com/LunarHUE/gosolid/pull/157) [`b47eafd`](https://github.com/LunarHUE/gosolid/commit/b47eafdbd964b47df4d5a0c6f7e0409663c18989) Thanks [@tristendillon](https://github.com/tristendillon)! - The root `src/routes/layout.tsx` is now the whole app shell, and `src/root.tsx` and `src/app.tsx` are gone.
  
  - The root layout's default export renders once, above the page and above any `<RouterView>` it holds, and stays mounted when the page or a secondary view navigates. A `<RouterView>` inside another view skips the root layout and leaves the head alone unless it gets `head`.
  - `export function Document(props: DocumentProps)` in the root layout renders `<html>`, `<head>` and `<body>` around `props.children`, which holds `<div id="app">` and the entry's scripts. It runs on the server only, outside hydration, and the Vite plugin strips it, and the imports only it uses, from the browser build. Without it the server renders a default document. The browser hydrates `#app`.
  - `unsafeHydrateDocument: true` on the Vite plugin, `createServerEntry` and `hydrateApp` hydrates the whole `document` instead. The root layout's default export then renders `<html>` with `<Head />` and `<Scripts />`, which `@lunarhue/gosolid/router` now exports along with `DocumentProps`. Without a root layout the plugin fails with GS414.
  - `createServerEntry` takes `layout` (the root layout's exports) in place of `root` and `app`, and `hydrateApp` no longer takes `app`. `<Outlet />` is removed.
  - A `<RouterView>` keeps each layout and the page mounted while the route it renders stays, so a navigation that only changes the query, or moves between pages under one layout, no longer mounts those layouts again.
  - create-gosolid templates no longer write `src/app.tsx`; `--tailwind` imports `app.css` from the root layout.
  
  To migrate a 0.1 app:
  
  1. Move what `src/app.tsx` rendered around `<RouterView />` into the root layout's default export, around `{props.children}`: providers, CSS imports and secondary `<RouterView>`s. A `status` or `fallback` on the page view becomes a layout that reads `useViewStatus()`.
  2. Move `src/root.tsx` into `export function Document(props: DocumentProps)` in the root layout, with `{props.children}` in place of `<Outlet />` and `<Scripts />`.
  3. Delete both files. While either exists, the generated entries fail with GS413.
  4. A custom `src/entry-server.tsx` passes `layout` from `import * as layout from "./routes/layout.tsx"`. A custom `src/entry-client.tsx` drops `app` and renders `<RouterView />` inside its provider.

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
