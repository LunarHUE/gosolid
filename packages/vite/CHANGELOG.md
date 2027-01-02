# @lunarhue/gosolid-vite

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

- [#413](https://github.com/LunarHUE/gosolid/pull/413) [`aa24183`](https://github.com/LunarHUE/gosolid/commit/aa2418372e24e0b27e7e43cc0ae56d881e42b9f9) Thanks [@tristendillon](https://github.com/tristendillon)! - Emit the assets and stylesheets that the root layout's `Document` reaches through an eager `import.meta.glob`, in its own body or in a component only it renders. In production their URLs were 404s.

- [#422](https://github.com/LunarHUE/gosolid/pull/422) [`cde1cd5`](https://github.com/LunarHUE/gosolid/commit/cde1cd55af7e38f41f272181749ff3c7bb34985f) Thanks [@tristendillon](https://github.com/tristendillon)! - `cap("site.info")` no longer needs `{}` when the capability takes no input, as with `gosolid.NewLoaderNoInput`. Passing `search` to a route without `route.search` now fails with a type error that names `RouteHasNoSearchSchema`, and the hover text on `RouteId` says to link an optional catch-all by its full id, such as `"/docs/[[...slug]]"`.

- [#412](https://github.com/LunarHUE/gosolid/pull/412) [`4bb66e4`](https://github.com/LunarHUE/gosolid/commit/4bb66e47d840ed7d8b91a54912915e8b86f98d70) Thanks [@tristendillon](https://github.com/tristendillon)! - A `defaultTimeZone` that is invalid, or that `timeZones` has no data for, now fails the build instead of the server's startup. The SSR error for a time zone without data names the zone and suggests `timeZones: "all"`. The docs now cover `defaultTimeZone`, the zones `"golden"` leaves out, and more formatting differences from browsers.

- [#416](https://github.com/LunarHUE/gosolid/pull/416) [`32bd4b6`](https://github.com/LunarHUE/gosolid/commit/32bd4b6c229e086d79fd74dc99a1a87b53c9644b) Thanks [@tristendillon](https://github.com/tristendillon)! - Serve `public/` files whose names contain a literal `#` or `?`, such as `h#q.txt`, in dev instead of answering 404.

## 0.3.5

### Patch Changes

- [#374](https://github.com/LunarHUE/gosolid/pull/374) [`11d7719`](https://github.com/LunarHUE/gosolid/commit/11d771955133e49f467d669fddcfe5695e176534) Thanks [@tristendillon](https://github.com/tristendillon)! - Under the Vite dev server, server-rendered `href()` and `<Link>` URLs follow the trailing-slash policy for every route of the app. Before, only links to the page being rendered did.

- [#373](https://github.com/LunarHUE/gosolid/pull/373) [`26c81e0`](https://github.com/LunarHUE/gosolid/commit/26c81e07c526b248223855611ef931974b9dcc98) Thanks [@tristendillon](https://github.com/tristendillon)! - The README now says that Vite answers `OPTIONS` requests itself in dev, so Go's `OPTIONS` and CORS handling doesn't run there. Set `server: { cors: false }` in `vite.config.ts` to send them to Go.

- [#377](https://github.com/LunarHUE/gosolid/pull/377) [`13df96d`](https://github.com/LunarHUE/gosolid/commit/13df96d93a8a71b9fa318b8c6328271f7dd22bd4) Thanks [@tristendillon](https://github.com/tristendillon)! - Stack frames of a failed server render in dev show paths from the app root, such as `src/routes/page.tsx:2:13`, whatever `outDir` is. They used to start with `../`. A file outside the app root gets its absolute path.

- [#376](https://github.com/LunarHUE/gosolid/pull/376) [`d9db881`](https://github.com/LunarHUE/gosolid/commit/d9db881c3a146399fa662dec644b1d8ffd4c575e) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev server now rebuilds after an edit to a Go package the server imports from a folder named `dist`, or from inside one. It used to serve stale output until another package changed. Build output embedded from `dist` still doesn't trigger a rebuild.

- [#377](https://github.com/LunarHUE/gosolid/pull/377) [`13df96d`](https://github.com/LunarHUE/gosolid/commit/13df96d93a8a71b9fa318b8c6328271f7dd22bd4) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev server answers `/__open-in-editor` itself instead of sending it to Go, so a click on a file in Vite's error overlay opens the editor. That works for compile errors and for failed server renders, whose overlay now has absolute paths. Upgrade the Go module too: it draws the overlay of a failed render.

- [#373](https://github.com/LunarHUE/gosolid/pull/373) [`26c81e0`](https://github.com/LunarHUE/gosolid/commit/26c81e07c526b248223855611ef931974b9dcc98) Thanks [@tristendillon](https://github.com/tristendillon)! - The READMEs no longer call the package a pre-0.1 release. They say GoSolid is pre-1.0 and that a minor release can still break the API.

- [#380](https://github.com/LunarHUE/gosolid/pull/380) [`074b6e9`](https://github.com/LunarHUE/gosolid/commit/074b6e9e8dd9daad8931c2cc890246ac98671c62) Thanks [@tristendillon](https://github.com/tristendillon)! - Modules that import the same `*.client.tsx` component now share it. Once one route has preloaded or shown the component, another route renders it without its `fallback`.

- [#369](https://github.com/LunarHUE/gosolid/pull/369) [`1f138d2`](https://github.com/LunarHUE/gosolid/commit/1f138d2d403688aae1b38b9cca1c1cf7af0c7f3d) Thanks [@tristendillon](https://github.com/tristendillon)! - GS104 catches browser globals read through a TypeScript cast or non-null assertion, such as `(window as any).name` and `window!.name`. With `ssrGlobals: "error"`, a build that passed before can now fail on one of these reads.
  
  GS104 no longer reports re-exported names, names bound by loops, `switch` blocks, enums and class expressions, or reads behind a guard such as `isServer || compact ? "" : window.name`.
  
  A `.server` import that only the root layout's `Document` reads no longer fails with GS102 when its name also appears in a string, a comment, JSX text, a type or a property name elsewhere in the layout.

- [#372](https://github.com/LunarHUE/gosolid/pull/372) [`616a089`](https://github.com/LunarHUE/gosolid/commit/616a089a8c4e4b19c48ae532fa49927e8f08dc32) Thanks [@tristendillon](https://github.com/tristendillon)! - Reduced the Vite plugin's bundle size by sharing syntax tree helpers across the SSR diagnostics and client import checks.

- [#373](https://github.com/LunarHUE/gosolid/pull/373) [`26c81e0`](https://github.com/LunarHUE/gosolid/commit/26c81e07c526b248223855611ef931974b9dcc98) Thanks [@tristendillon](https://github.com/tristendillon)! - The README now says that Go doesn't serve `public/.well-known/`, in dev or in production, and shows how to serve such a file with `gosolid.WithRewrite`.

## 0.3.4

### Patch Changes

- [#363](https://github.com/LunarHUE/gosolid/pull/363) [`44d3a2c`](https://github.com/LunarHUE/gosolid/commit/44d3a2cf133635a69d974a3e9e7d3f2f59811e6e) Thanks [@tristendillon](https://github.com/tristendillon)! - The READMEs now say that `@lunarhue/gosolid-intl` does not include `Intl.Collator`, so `localeCompare()` sorts in code-unit order during SSR. That can differ from the browser's order and make clicks in a hydrated list select the wrong item. Sort in a Go loader and render that order in the client.
  
  Upgrade the Go module too. Its `localeCompare()` warning now explains this instead of telling you to enable `@lunarhue/gosolid-intl`.

## 0.3.3

### Patch Changes

- [#354](https://github.com/LunarHUE/gosolid/pull/354) [`6551fef`](https://github.com/LunarHUE/gosolid/commit/6551fefa3f396b19027613f30293eb80f4876641) Thanks [@tristendillon](https://github.com/tristendillon)! - Images, `public/` files and `base: "/_client/"` now work in `vite` dev as they do in production.
  
  - An imported image has the same URL in server-rendered HTML as in the browser. It used to be a hashed `/assets/` URL that nothing served, so the image stayed broken after hydration.
  - Files in `public/` load on Vite's port and on Go's, directly and through `WithRewrite`. Go's redirects, proxies, handlers and routes without params still come first.
  - With `base: "/_client/"`, pages load their scripts and stylesheets under it instead of getting 404s.
  
  Upgrade the Go module along with the npm packages: `public/` files need both.

- [#352](https://github.com/LunarHUE/gosolid/pull/352) [`37acce9`](https://github.com/LunarHUE/gosolid/commit/37acce9e1a9d9c9ec2849d2c90b0c76d03405635) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev proxy no longer leaves the client hanging when Go cuts a response off partway. The client's request now fails at once, as it does in production. Event streams and long polls that stay quiet for more than 30 seconds stay open: the 30-second limit now covers only the wait for response headers.

- [#352](https://github.com/LunarHUE/gosolid/pull/352) [`37acce9`](https://github.com/LunarHUE/gosolid/commit/37acce9e1a9d9c9ec2849d2c90b0c76d03405635) Thanks [@tristendillon](https://github.com/tristendillon)! - `go.tags` now reaches the `gosolid gen` the dev server runs, so `capabilities.gen.d.ts` includes capabilities registered in files behind those build tags. A custom `go.gen` shell command still sets its own tags.
  
  The dev server also keeps `-tags` saved with `go env -w` when it builds the Go server, and reads quoted `GOFLAGS` such as `'-tags=a b' '-ldflags=-s -w'` as Go does.

- [#347](https://github.com/LunarHUE/gosolid/pull/347) [`d703c9b`](https://github.com/LunarHUE/gosolid/commit/d703c9b63263d372ace1aff3954cfec2d1db1274) Thanks [@tristendillon](https://github.com/tristendillon)! - Stop browsers from keeping files without a hash in their name for a year. Go used to serve everything under `/_client/assets/` as immutable, so a changed `public/assets/logo.svg`, or a file your own `entryFileNames` or `assetFileNames` name without `[hash]`, stayed stale after a deploy. `vite build` now lists the files it named by their hash in `dist/client/.vite/gosolid-assets.json`, and Go revalidates the rest. Upgrade the Go module along with the npm packages: the new Go module revalidates every asset of a build without that list.

- [#343](https://github.com/LunarHUE/gosolid/pull/343) [`6c36f72`](https://github.com/LunarHUE/gosolid/commit/6c36f72899e70787182f67c12debacbd8483d7f2) Thanks [@tristendillon](https://github.com/tristendillon)! - Style production pages the way dev does. A cold load now links the CSS of shared modules before the page's own, in import order, so a page's overrides win. CSS modules and imported assets that only the root layout's `Document` uses are now in the browser build. With `build.cssCodeSplit: false`, every page links the one stylesheet Vite writes.

## 0.3.2

### Patch Changes

- [#336](https://github.com/LunarHUE/gosolid/pull/336) [`92dba29`](https://github.com/LunarHUE/gosolid/commit/92dba292c0fb48598531e773992de9092e09906c) Thanks [@tristendillon](https://github.com/tristendillon)! - A page can export a `RouteContract` type for the input it takes and the result it gives back, and `RouteContract<R>` reads it for any route id. Your app can then type both ends of an interaction, such as an edit form opened in a drawer, without a second table of routes. The fields are your own, and a page without a contract gives `undefined`. Contracts are types only, so bundles and `routes.json` don't change.
  
  `./$types` in a page's folder now has `RouteId`, the id of that page.

- [#336](https://github.com/LunarHUE/gosolid/pull/336) [`92dba29`](https://github.com/LunarHUE/gosolid/commit/92dba292c0fb48598531e773992de9092e09906c) Thanks [@tristendillon](https://github.com/tristendillon)! - `RouteMeta<R>` gives the type of a route's merged `route.meta`, with literal values, for any route id. It follows the merge in `routes.json` and `useRouteMeta()`: a page's key replaces its layouts', a key left out inherits, and a key nobody sets isn't in the type. A wrapper around `<Link>` or `navigate` can use it to accept only the routes whose meta opts in. `InferMeta` does the same for a list of route modules.
  
  The generated `routes.gen.d.ts` imports new types from `@lunarhue/gosolid`, so upgrade it together with `@lunarhue/gosolid-vite`.

## 0.3.1

### Patch Changes

- [#323](https://github.com/LunarHUE/gosolid/pull/323) [`b768e86`](https://github.com/LunarHUE/gosolid/commit/b768e869fe28a994f5631a7bcf5b89506b66260d) Thanks [@tristendillon](https://github.com/tristendillon)! - Pre-bundle the GoSolid runtime and what the routes import when `vite` starts with a cold cache, so the first visit no longer reloads the page or crashes hydration with two copies of Solid. Your own `optimizeDeps` settings still apply.

- [#323](https://github.com/LunarHUE/gosolid/pull/323) [`43d3268`](https://github.com/LunarHUE/gosolid/commit/43d32685e0012c29f3a3ec4e0d37b7a5730be41b) Thanks [@tristendillon](https://github.com/tristendillon)! - Serve modules outside `src/` in dev. Files such as `lib/helper.ts` and `data/items.json`, and every route of a `create-gosolid --no-src` app, got Go's 404 page under `vite` and never hydrated. Opening Go's port directly also needs the matching Go module version.

- [#323](https://github.com/LunarHUE/gosolid/pull/323) [`2339d5c`](https://github.com/LunarHUE/gosolid/commit/2339d5c88207b5bf6a5528d1da4eb4f122eafade) Thanks [@tristendillon](https://github.com/tristendillon)! - Compile the dev server's `ssr.js` in the same Solid mode as the browser's modules, so content inside `<Show>` hydrates under `vite` instead of staying dead with a "Hydration key miss" warning. Production builds don't change.

- [#321](https://github.com/LunarHUE/gosolid/pull/321) [`35120ae`](https://github.com/LunarHUE/gosolid/commit/35120ae1b096e165a4017717f2fe5f3f46aafcc1) Thanks [@tristendillon](https://github.com/tristendillon)! - `routes.json` now lists the `meta` keys of one layout or page alphabetically, after those of the layouts around it. With Go module v0.3.1, layout middlewares run from the root layout to the page whatever their names are. Before, Go ran them all alphabetically.
  
  Upgrading: update the plugin and the Go module together, and rebuild `dist` with the new plugin. The file's format is unchanged, so either half still runs with the other's 0.3.0. But a `dist` built by the 0.3.0 plugin lists the keys of one layout or page in source order, and Go v0.3.1 follows that order on routes with layouts. Ship `routes.json` as the plugin wrote it, because a tool that re-encodes it with sorted keys loses the order.

- [#322](https://github.com/LunarHUE/gosolid/pull/322) [`e63d944`](https://github.com/LunarHUE/gosolid/commit/e63d944b37eea53843c4dbf9eddce6e692627d06) Thanks [@tristendillon](https://github.com/tristendillon)! - Render Solid `lazy()` components on the server, in production builds and under `vite`. A cold load of a route that used one answered 500. The page now links the component's chunk and stylesheets, and the browser loads the chunk before it hydrates. Upgrade both packages together.

## 0.3.0

### Minor Changes

- [#197](https://github.com/LunarHUE/gosolid/pull/197) [`fdbe937`](https://github.com/LunarHUE/gosolid/commit/fdbe9372b588af62e27e7133f1d56394becd32f1) Thanks [@tristendillon](https://github.com/tristendillon)! - A default import of a `*.client.tsx` component, `import Chart from "./Chart.client"`, is now a `clientOnly()` component in modules that run on both sides: it takes an optional `fallback`, has `Chart.preload()`, and stays out of `ssr.js`. In a `*.client` module or the client entry the import stays static, with the same props and `preload()`. Update `@lunarhue/gosolid` and `@lunarhue/gosolid-vite` together. The plugin writes a `*.d.client.ts` file beside each component for its types, so set `"allowArbitraryExtensions": true` in `tsconfig.json` and add `*.d.client.ts` to `.gitignore`. New apps have both. Set `clientBoundaries: false` to keep the old behavior.

- [#199](https://github.com/LunarHUE/gosolid/pull/199) [`1924c8e`](https://github.com/LunarHUE/gosolid/commit/1924c8e3542096fc153808cb992079d81dca0ade) Thanks [@tristendillon](https://github.com/tristendillon)! - A failed loader now shows `not-found.tsx` with a 404 or the nearest `error.tsx` with a 500, on cold loads and on navigation. Wrap a key in the new `optional()` to keep its failure on `props.data.<key>.error()` as before.

## 0.2.4

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

### Patch Changes

- [#179](https://github.com/LunarHUE/gosolid/pull/179) [`c2ca7e7`](https://github.com/LunarHUE/gosolid/commit/c2ca7e763462d53f1bad8ed3f6a983072cb4c6e3) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev console no longer freezes the browser when the Vite dev server restarts. It used to forward the `[vite]` error that Vite logs when a send fails on a closed socket, which caused another failed send, and so on without end. `console.error` calls that start with `[vite]` now stay in DevTools. Everything else still reaches the terminal.

## 0.2.1

No changes in this release.

## 0.2.0

### Minor Changes

- [#154](https://github.com/LunarHUE/gosolid/pull/154) [`f525b02`](https://github.com/LunarHUE/gosolid/commit/f525b02f7b7831450b316ac4a88f91938439b80d) Thanks [@tristendillon](https://github.com/tristendillon)! - Add `<ClientOnly>` and `createHydrated()` for inline browser-only JSX, static `GS104` SSR browser-global warnings (`gosolid({ ssrGlobals })`) and dev SSR stack-trace symbolication (`/__gosolid/symbolicate`) in `@lunarhue/gosolid-vite`, and an `ssr_test.go` smoke test using `go/gosolid/gosolidtest` to the `create-gosolid` base template.

- [#155](https://github.com/LunarHUE/gosolid/pull/155) [`0ef4244`](https://github.com/LunarHUE/gosolid/commit/0ef424407e4a41543679eaacfda2a544a8130569) Thanks [@tristendillon](https://github.com/tristendillon)! - The `go` option now records the running Go server in `.gosolid/tmp/server.pid`, and on start stops a server an earlier `vite` left behind (after `SIGKILL`, a closed terminal or a cancelled task), so the next run no longer fails with `bind: address already in use`. It checks that the recorded PID still runs `.gosolid/tmp/server` before it signals anything, so a PID the system gave to another program is left alone. The new `gosolid stop` command does the same from the command line: SIGTERM to the server's process group, SIGKILL after `--timeout` (5s). Both are Unix only.

- [#154](https://github.com/LunarHUE/gosolid/pull/154) [`f525b02`](https://github.com/LunarHUE/gosolid/commit/f525b02f7b7831450b316ac4a88f91938439b80d) Thanks [@tristendillon](https://github.com/tristendillon)! - Introduce the opt-in `@lunarhue/gosolid-intl` package and `gosolid({ intl: { locales, defaultLocale, timeZones, defaultTimeZone, extras } })` Vite plugin option to bundle per-locale FormatJS ECMA-402 `Intl` polyfills and time zone data into `ssr.js` while keeping Go binaries free of ICU.

- [#154](https://github.com/LunarHUE/gosolid/pull/154) [`f525b02`](https://github.com/LunarHUE/gosolid/commit/f525b02f7b7831450b316ac4a88f91938439b80d) Thanks [@tristendillon](https://github.com/tristendillon)! - Add locked pure-computation Web Platform globals to GoSolid's QuickJS SSR engine (`URL`, `URLSearchParams`, `TextEncoder`, `TextDecoder`, `crypto.getRandomValues`, `crypto.randomUUID`, `Event`, `CustomEvent`, `EventTarget`, `AbortController`, `AbortSignal`, `structuredClone`, `setInterval`, `clearInterval`, `reportError`, stateless `performance`, expanded `console`, and locked native `atob`/`btoa`/`DOMException`/`queueMicrotask`/`WeakRef`/`FinalizationRegistry`). Any polyfills your app previously bundled for these globals are now ignored, and boot-time timers log a warning instead of failing bundle load. Render failures on missing browser, Node, or omitted Web globals now emit actionable `GS820`–`GS822` hints (including Solid 2 `createEffect` / `serverEffect` detection) in both dev and production logs.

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

### Patch Changes

- [#144](https://github.com/LunarHUE/gosolid/pull/144) [`42dbabf`](https://github.com/LunarHUE/gosolid/commit/42dbabf5fedc1244aba2e67ced818b60f4ac7cf6) Thanks [@tristendillon](https://github.com/tristendillon)! - Support optional catch-all routes. A `[[...slug]]` folder serves the path above it and every path below it from one page: `docs/[[...slug]]/page.tsx` matches `/docs` with `params.slug` set to `""` and `/docs/a/b` with `"a/b"`. routes.json marks the route with `"optionalSplat": true`, the Go matcher registers both patterns, and `href()` leaves the segment out when the param is missing or empty. The client router no longer matches `/docs` against a required `[...slug]` route, which Go never did.

## 0.1.4

### Patch Changes

- [#143](https://github.com/LunarHUE/gosolid/pull/143) [`4bc1846`](https://github.com/LunarHUE/gosolid/commit/4bc18467df67823a850c04a935dafb0ef0a71ee3) Thanks [@tristendillon](https://github.com/tristendillon)! - Layouts can read the matched page's `route.meta`. `useRouteMeta()` returns the meta of the route's layouts and page merged the way routes.json merges it, typed from `AppMeta` and your middleware rules, so an `(auth)` layout can title its card from `meta().frame?.title` on each page. `useRouteMatches()` lists the layouts and page outermost first, each with its own meta, and `ViewHandle` gains `matches` and `meta`. Both work in server renders and hydration and update on navigation. `virtual:gosolid/routes` now names each layout by its file in `layoutIds`, and leaves a `page.client.tsx` page's meta out in the browser too.

## 0.1.3

### Patch Changes

- [#139](https://github.com/LunarHUE/gosolid/pull/139) [`380653f`](https://github.com/LunarHUE/gosolid/commit/380653f5b28c44c3b657469f26a7c5df1553caf3) Thanks [@tristendillon](https://github.com/tristendillon)! - The `go` dev server watches only what the Go server is built from instead of every file under `go.dir`. It runs `go list -deps` on `go.pkg` (and on `go.gen.pkg` when codegen analyzes another package) with the dev build tags, and watches the folder of each package in the main module, a `go.work` module or a local `replace`, each without its subfolders, along with `go.mod`, `go.sum`, `go.work`, `go.work.sum` and the files `//go:embed` covers. The list is refreshed after every rebuild, so new imports are picked up. A `go.mod` at the root of a monorepo no longer makes the dev server crawl `.worktrees/`, docs or unrelated packages, or fail on symlink loops with `ELOOP`. `go.watch` globs skip folders that `go.dir`'s `.gitignore` ignores and never follow symlinks, and can now name a single file.

## 0.1.2

### Patch Changes

- [#135](https://github.com/LunarHUE/gosolid/pull/135) [`18d492a`](https://github.com/LunarHUE/gosolid/commit/18d492a7b9b5861d974e80899a11463f1efa077b) Thanks [@tristendillon](https://github.com/tristendillon)! - - Fix generated layout `$types.d.ts` to import `JSX` from `@solidjs/web` instead of `solid-js` (Solid 2.0 compatibility under `skipLibCheck: false` and type-aware linting).
  - Add the `gosolid-vite types` CLI bin (`--routes`, `--out`, `--root`) to generate `.gosolid/` route types without starting Vite.
  - Ship ambient virtual module declarations at `@lunarhue/gosolid-vite/client` covering `virtual:gosolid/routes`, `virtual:gosolid/assets`, and other virtual modules.

## 0.1.1

### Patch Changes

- [#117](https://github.com/LunarHUE/gosolid/pull/117) [`d4a6e96`](https://github.com/LunarHUE/gosolid/commit/d4a6e961df138848aeaa1bb02d982601542829aa) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev server builds the Go binary with `-tags gosolid_dev`, which is now the only build that has the dev proxy. A new `go.tags` option adds more build tags, and any `-tags` in `GOFLAGS` are kept rather than replaced.

## 0.1.0

### Minor Changes

- [#80](https://github.com/LunarHUE/gosolid/pull/80) [`7c093c9`](https://github.com/LunarHUE/gosolid/commit/7c093c9bb04ce27e18a1769c3b574c59e3f9524e) Thanks [@tristendillon](https://github.com/tristendillon)! - Keep browser code out of `ssr.js` and server code out of the browser. A static import of a `*.client.ts(x)` module from the server bundle or a route module fails the build or dev request with a message pointing at `clientOnly()`, `if (!isServer)` and `page.client.tsx`; a dynamic one that the bundler can't drop fails the build. An import of a `*.server.ts(x)` module, `src/root.tsx` or the server entry from the browser fails the same way. `import type` crosses either way. In the server bundle the plugin removes the loader from each `clientOnly()` call, so its module never enters `ssr.js`.
  
  A folder can hold `page.client.tsx` in place of `page.tsx` for a page only the browser renders. The server bundle never imports it and renders the route's layouts around an empty page; the browser mounts the page after hydration. routes.json takes the route's `meta` from its layouts, so Go middleware still guards it, and the generated `PageProps` give it no `data`. `ScannedRoute` has `clientOnly: true` for such a route.

- [#99](https://github.com/LunarHUE/gosolid/pull/99) [`962e454`](https://github.com/LunarHUE/gosolid/commit/962e454e83659aa432c8158892a8444cc1fb545c) Thanks [@tristendillon](https://github.com/tristendillon)! - routes.json reads `route.meta` and `route.data` from each page and layout, as `defineRoute` returns them. A module that still exports `meta` or `data` on its own fails the build with a pointer to `defineRoute`, so an auth rule is never dropped without a word. `RouteModuleExports` has `route` in place of `meta` and `data`. The generated `PageProps`, `LayoutProps` and `RouteRegistry` infer from `typeof Page.route`.

- [#72](https://github.com/LunarHUE/gosolid/pull/72) [`3d2c6ba`](https://github.com/LunarHUE/gosolid/commit/3d2c6ba83d2c1dad4ba2cb9efc426b9454a5ba58) Thanks [@tristendillon](https://github.com/tristendillon)! - Print the Go server's log in one format. JSON request records from Go become lines like `GET /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)`, `go gen`, `go build` and `ssr ready` print as `✓` steps with their time, and anything else Go writes, such as a panic, prints as it is. The new `log` option sets the timing detail (`render`, `summary`, `detailed` or `off`, overridden by `GOSOLID_LOG_TIMINGS`) and whether asset requests show. The plugin's logger also drops Vite's `(ssr) connected.` message, and the ssr build no longer warns `MISSING_NAME_OPTION_FOR_IIFE_EXPORT` when the server entry has exports.
  
  `formatGoLog` is replaced by `formatGoLine`, which takes the log options and no longer prefixes lines with `[go]`.

- [#79](https://github.com/LunarHUE/gosolid/pull/79) [`41fbd88`](https://github.com/LunarHUE/gosolid/commit/41fbd88119cd926533ebd2c976f58086b926ff40) Thanks [@tristendillon](https://github.com/tristendillon)! - `virtual:gosolid/routes` emits `errorLevels` next to `errors`, and the scanner's `ScannedRoute` has it too: for each `error.tsx`, the index into `[...layouts, page]` its boundary wraps. `./$types` exports `ErrorProps` (`error`, `reset`, `params`) for every folder with an `error.tsx`. In dev, each change to a watched source file sends browsers the `gosolid:source-changed` HMR event (`SOURCE_CHANGED_EVENT`). Go's dev mode uses it: when a server render fails under `WithDevProxy`, Go answers 500 with an HTML page that shows the error, its stack and the route, opens Vite's error overlay with click-to-open stack frames, and reloads when a source file changes. Production still answers a plain `500 Internal Server Error` and logs the error on the server only.

- [#70](https://github.com/LunarHUE/gosolid/pull/70) [`5286da5`](https://github.com/LunarHUE/gosolid/commit/5286da5b32458af8768716ca17ee9a9c00250b4b) Thanks [@tristendillon](https://github.com/tristendillon)! - Add the `go` option, which makes `vite` the whole dev loop. The dev server runs `gosolid gen`, builds the Go package, starts it with `GOSOLID_DEV` set to Vite's bound address, rebuilds and restarts it when a `.go` file changes, keeps the old server when a build fails, and stops it when Vite exits. App requests are proxied to `go.addr`. `go.external` or `GOSOLID_GO_SERVER` points the proxy at a Go server you run yourself instead.
  
  This replaces `gosolid dev`, `gosolid build` and `gosolid.yaml`, and the `goServer` and `codegen` options: use `go: { external }` for `goServer`, and `go.gen` and `go.watch` for `codegen`. `installCodegen` and `CodegenOptions` are gone.

- [#53](https://github.com/LunarHUE/gosolid/pull/53) [`45c86a1`](https://github.com/LunarHUE/gosolid/commit/45c86a1f771e34c4786da9dfc07c9051cadae371) Thanks [@tristendillon](https://github.com/tristendillon)! - Add the `goServer` option, which puts Vite in front of Go in dev. With `gosolid({ goServer: "http://127.0.0.1:8080" })` the app is opened on Vite's port: Vite serves its own paths (`/@vite/`, `/@fs/`, `/@id/`, `/src/`, `/node_modules/`, `/_client/`, `/__gosolid/`) and proxies every other request to Go, keeping the `Host` header. These are the paths Go's `GOSOLID_DEV` proxy sends to Vite, so the two never forward a request back and forth. `goServerProxy` and `VITE_PATH_PREFIXES` are exported for custom setups.

- [#69](https://github.com/LunarHUE/gosolid/pull/69) [`f7811b5`](https://github.com/LunarHUE/gosolid/commit/f7811b579c769daef29c37028007dfb5f4331fd3) Thanks [@tristendillon](https://github.com/tristendillon)! - `vite build` now keeps the `.gitkeep` files in `dist/` and `dist/client/`. Emptying the client folder used to delete `dist/client/.gitkeep`, which dirtied `git status` and could leave a fresh clone without the folder Go's `//go:embed all:dist` needs. The new `keepGitkeep(dirs)` plugin does the work: it records each `.gitkeep` when the build starts and writes back any that were deleted once the bundle is written. The client environment uses it for `<outDir>` and its own folder.

- [#82](https://github.com/LunarHUE/gosolid/pull/82) [`944a100`](https://github.com/LunarHUE/gosolid/commit/944a1008a33e53cac39be186da1d79fee987e488) Thanks [@tristendillon](https://github.com/tristendillon)! - routes.json carries each layout's `data` export in the data of every route under it, keyed `$layout[i].key` by the layout's index in `layouts`, and keeps `{ $search }` inputs from `search()`. Data keys starting with `$` are reserved and fail the build. The generated `LayoutProps` has `data: InferData<typeof Layout>`, the reads of the layout's own keys.

- [#90](https://github.com/LunarHUE/gosolid/pull/90) [`04728c6`](https://github.com/LunarHUE/gosolid/commit/04728c6e97579047018e711e850af2ce137c55ee) Thanks [@tristendillon](https://github.com/tristendillon)! - The package root now exports only the plugin (`gosolid`, named and default), its option types (`GoSolidPluginOptions`, `GoGoSolidOptions`, `GoSolidLogOptions`, `BuildOptions`, `ResolvedGoSolidOptions`, `GoSolidPluginApi`), `resolveOptions`, and the route helpers `scanRoutes`, `buildRouteManifest`, `serializeRouteManifest`, `generateRouteTypes` and `writeRouteTypes` with their types. The build, virtual-module, dev-server, Go supervisor, logger and client/server boundary internals are no longer exported. Nothing documented used them, and dropping them now, before 0.1, keeps them free to change.

- [#38](https://github.com/LunarHUE/gosolid/pull/38) [`ad3bf26`](https://github.com/LunarHUE/gosolid/commit/ad3bf26d6b3039954311259eb901d733c5e36fec) Thanks [@tristendillon](https://github.com/tristendillon)! - Scan `src/routes/` for file routes. `scanRoutes` reads `page`, `layout`, `error` and `not-found` files, leaves route groups like `(authed)/` out of the URL, and turns `[id]` into `{id}` and `[...path]` into `{path...}`. It throws when two routes would conflict under Go's `net/http` rules, or when a splat isn't the last segment. `buildRouteManifest` turns the scan into `routes.json`, merging each route's layout `meta` into its own and checking `data` descriptors. The plugin scans on `buildStart` and exposes the result as `api.routes()`. Its `api` type is now `GoSolidPluginApi`.

- [#41](https://github.com/LunarHUE/gosolid/pull/41) [`d708ca4`](https://github.com/LunarHUE/gosolid/commit/d708ca41309d0b754cc548ee121bc2ef4ac9bbcc) Thanks [@tristendillon](https://github.com/tristendillon)! - Generate route types. The plugin now writes `.gosolid/routes.gen.d.ts`, which adds every page route to `RouteRegistry` by id with its `params` and `search`, and a `.gosolid/types/<folder>/$types.d.ts` per route folder with `PageProps`, `LayoutProps` or `NotFoundProps`. A page's `context` comes from the `meta` of the page and the layouts above it, typed from `ServerMiddleware`. Add `src/routes` and `.gosolid/types` to `rootDirs` so `import type { PageProps } from "./$types"` resolves. Files are rewritten only when their content changes, the dev server regenerates them when routes are added or removed, and stale `$types.d.ts` files are deleted. `generateRouteTypes` and `writeRouteTypes` are exported for tools outside Vite.

- [#52](https://github.com/LunarHUE/gosolid/pull/52) [`66282cd`](https://github.com/LunarHUE/gosolid/commit/66282cdc87e1663f4e52d6b98ee882caa5dca88b) Thanks [@tristendillon](https://github.com/tristendillon)! - Type `search` in generated `PageProps` and `NotFoundProps` as an accessor, `() => InferSearch<...>`, to match the router's `props.search()`.

- [#49](https://github.com/LunarHUE/gosolid/pull/49) [`f2f0744`](https://github.com/LunarHUE/gosolid/commit/f2f07443e58c41c55c75c46461073b1e6883327d) Thanks [@tristendillon](https://github.com/tristendillon)! - Build the client and the server. When `src/entry-server.tsx` exists, `vite build` writes `dist/client/` for the browser, `dist/ssr.js` as one self-contained ES2023 IIFE for quickjs-ng, and `dist/routes.json` with each route's `meta` and `data`. An import of a Node built-in in the server bundle fails the build. The dev server serves `/__gosolid/routes.json` and `/__gosolid/ssr.js` with a revision in `X-GoSolid-SSR-Rev` and `ETag`, answers 304 to `If-None-Match`, and turns `POST /__gosolid/server-ready` into a `gosolid:server-restarted` HMR event. New options: `outDir`, `ssrEntry`, `clientEntry`, and `codegen`, which runs `gosolid gen` (or your command) when Go files change.

- [#74](https://github.com/LunarHUE/gosolid/pull/74) [`1e7d722`](https://github.com/LunarHUE/gosolid/commit/1e7d722635bbaa74837c852a5c4bdbddfa46f8bd) Thanks [@tristendillon](https://github.com/tristendillon)! - Generate what an app used to write by hand. `virtual:gosolid/routes` exports the route table from the routes folder, `not-found.tsx` and `error.tsx` included, with lazy imports in the browser and static ones in the server bundle, and is regenerated when a route is added or removed in dev. When `src/entry-client.tsx` or `src/entry-server.tsx` doesn't exist and the routes folder does, the plugin builds `virtual:gosolid/entry-client.tsx` or `virtual:gosolid/entry-server.tsx`, which render `src/app.tsx` inside the router and `src/root.tsx` as the document when those exist. `vite build` builds the client before the server bundle, which reads `dist/client/.vite/manifest.json` through `virtual:gosolid/assets` to link the hashed entry, its CSS and modulepreload hints, so apps drop the fixed `client.js` entry name. The plugin sets `base` to `/_client/` for builds unless the config sets one. `environmentsConfig` now takes the entry ids (`AppEntries`) instead of which entries exist (`PresentEntries`).

### Patch Changes

- [#112](https://github.com/LunarHUE/gosolid/pull/112) [`d1b0a76`](https://github.com/LunarHUE/gosolid/commit/d1b0a76530a22e18eb061637d17aa260a5a05b3c) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` now writes `.gosolid/capabilities.gen.d.ts` by default, beside `routes.gen.d.ts`, and the dev server's `go.gen` does the same whether or not the app has a `src/` folder. Point `tsconfig.json` at `".gosolid/*.d.ts"` instead of `".gosolid/routes.gen.d.ts"`, delete the old `src/capabilities.gen.ts` and drop it from `.gitignore`, since `.gosolid/` is already ignored. New apps from `create-gosolid` start this way, and `--no-src` no longer rewrites the `gosolid gen` command.

- [#103](https://github.com/LunarHUE/gosolid/pull/103) [`da83fbe`](https://github.com/LunarHUE/gosolid/commit/da83fbe5f9d6c48642f411b1a8941b5efff29077) Thanks [@tristendillon](https://github.com/tristendillon)! - Faster dev and build loops on large apps. The dev server keeps its SSR revision when you edit a `.go` file, `go.mod`, `go.sum`, a `*.client.ts(x)` module or a plain stylesheet, so Go no longer waits on a fresh `ssr.js` for changes that can't affect it. A stylesheet the server bundle imports with `?inline` or `?raw`, and CSS modules, still make a new revision. With `go` set, the dev server builds `ssr.js` alongside each new `routes.json` and warms both once it starts listening. The dev Go binary links with `-ldflags=-s -w`, which roughly halves link time.
  
  `vite build` imports route modules for `routes.json` in parallel and writes route types once per build instead of once per environment plus the internal manifest server. On a 107-route app the `routes.json` step went from 2.4–3.5 s to 1.4–1.6 s.

- [#81](https://github.com/LunarHUE/gosolid/pull/81) [`2d9a453`](https://github.com/LunarHUE/gosolid/commit/2d9a453653ccfebb70b46ceba38dc19f8898d522) Thanks [@tristendillon](https://github.com/tristendillon)! - Dev pages no longer flash unstyled on a full reload. `virtual:gosolid/assets` in the dev `ssr.js` lists every stylesheet the browser will load as `<path>?direct`, for the entry and for each route, read from the bundle's module graph, so even the first request before any browser has loaded the client entry gets them. `?inline`, `?raw` and `?url` imports, and stylesheets that only server-only modules import, are left out, as in a production build. The client entry imports the new `virtual:gosolid/dev-styles` in dev, which removes each `?direct` link once Vite injects its own `<style>` for that file, so CSS hot updates aren't hidden under a stale copy. Builds don't include it.
  
  `devAssets()` takes the stylesheets as a second argument, `entryClientModule()` takes a list of dev imports instead of the dev console id, and `devStyles()`, `devStyleUrl()`, `installDevStyles()`, `devStylesModule()` and `DEV_STYLES_ID` are exported.

- [#112](https://github.com/LunarHUE/gosolid/pull/112) [`c2b0d08`](https://github.com/LunarHUE/gosolid/commit/c2b0d08ded570e0e26f48d9721df829dfa567ec2) Thanks [@tristendillon](https://github.com/tristendillon)! - Dev log failures read better. A `✗` line is red all through, and the output of a failed `go build`, `gosolid gen` or custom `go.gen` command sits under it in a `│` gutter instead of starting at column 0, with `file:line:col` left whole. Plain lines the Go server prints outside `slog`, such as `bind: address already in use` or a panic, get the `go` badge and a gutter, red and logged as errors when they come on stderr.

- [#98](https://github.com/LunarHUE/gosolid/pull/98) [`02338a0`](https://github.com/LunarHUE/gosolid/commit/02338a0bcbc07320594cdfc3c2a4ded03ebb492a) Thanks [@tristendillon](https://github.com/tristendillon)! - Build and dev errors now start with a `gosolid[GSnnn]:` code: `GS1xx` for import boundaries, `GS2xx` for the route tree, `GS3xx` for `meta` and `data`, and `GS4xx` for build and dev wiring. `node_modules/@lunarhue/gosolid/ERRORS.md` explains each code.

- [#112](https://github.com/LunarHUE/gosolid/pull/112) [`d1b0a76`](https://github.com/LunarHUE/gosolid/commit/d1b0a76530a22e18eb061637d17aa260a5a05b3c) Thanks [@tristendillon](https://github.com/tristendillon)! - `go.gen` takes `{ pkg, out }` to run the built-in `gosolid gen` on another package or into another file, so `gen: { pkg: "./webui" }` replaces a hand-written `go run ... gosolid gen --pkg ./webui` command and keeps the short `go ✓ gen` log line.

- [#112](https://github.com/LunarHUE/gosolid/pull/112) [`7153011`](https://github.com/LunarHUE/gosolid/commit/7153011eb18bd521685d237710156bc839d0b854) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev proxy to the Go server opens a new connection per request and gives up on a request after 30 seconds. Reusing a kept-alive socket to a server that had just restarted could fail the next request, more often through a forwarded port such as VS Code's over SSH.

- [#106](https://github.com/LunarHUE/gosolid/pull/106) [`433b626`](https://github.com/LunarHUE/gosolid/commit/433b6268e00f25c9ac602fb0d0fc531e74ee78ad) Thanks [@tristendillon](https://github.com/tristendillon)! - `vite build` now minifies `dist/ssr.js`. Vite leaves server builds unminified, so the plugin sets `minify: "oxc"` on the `ssr` environment unless the app sets `build.minify` or `environments.ssr.build.minify` itself. The dev server's `/__gosolid/ssr.js` stays unminified. On `examples/basic`, ssr.js drops from 479 KB to 198 KB (124 KB to 67 KB gzipped).

- [#107](https://github.com/LunarHUE/gosolid/pull/107) [`031f1bf`](https://github.com/LunarHUE/gosolid/commit/031f1bf01cebc4152f88cb76f11262eab7cc9b0c) Thanks [@tristendillon](https://github.com/tristendillon)! - The dev server builds `ssr.js` per route. `/__gosolid/ssr.js?route=<id>`, with one `route` parameter per route a render shows, bundles only those routes, their layouts and error modules, and the not-found route. Go's dev mode asks for that bundle and keeps one runtime per set of routes, built the first time it renders after a change. Plain `/__gosolid/ssr.js` still bundles every route. The dev server no longer builds the whole `ssr.js` at startup or with each new `routes.json`. On `examples/basic` with 100 extra routes, the first server render's bundle build drops from about 1.2s to 0.65s and the rebuild after an edit from about 650ms to 350ms.

- [#53](https://github.com/LunarHUE/gosolid/pull/53) [`45c86a1`](https://github.com/LunarHUE/gosolid/commit/45c86a1f771e34c4786da9dfc07c9051cadae371) Thanks [@tristendillon](https://github.com/tristendillon)! - Type a route's `context` by the rule its `meta` gives each middleware. `.gosolid/context.gen.d.ts` now re-exports `InferContext` from `@lunarhue/gosolid` instead of its own copy, which took the union of every rule's context. A page under an `auth: { session: "optional" }` layout that sets `session: "required"` got `viewer: Viewer | null`; it now gets `Viewer`.
