# End-to-end tests

Playwright specs that drive the compiled [examples/basic](../examples/basic) and [examples/tailwind](../examples/tailwind) binaries in Chromium.

From the repo root, after `bun install` and `bun run build`:

```sh
bunx playwright install chromium   # once
bun run e2e                        # builds both examples, then runs the suite
```

`bun run e2e` runs `build:app` in `examples/basic` and `examples/tailwind`, which each write `bin/server`. Playwright starts that binary on port 8787 (`E2E_PORT` changes it) and stops it afterwards. With the binary already built, `bun run --cwd e2e test` skips the build.

`E2E_BASE_URL=http://127.0.0.1:8080` points the suite at a server that is already running, and Playwright starts none. The version skew specs start and restart servers of their own, so they skip then. `E2E_BROWSER` picks `chromium` (the default), `firefox` or `webkit`.

| Spec | What it checks |
| --- | --- |
| `ssr.spec.ts` | The shell streams before the slow loader finishes; hydration makes no `/_data` request; `head` sets the title. |
| `navigation.spec.ts` | Links navigate over `/_data` NDJSON without a page load; search params; scroll restoration on Back. |
| `scroll.spec.ts` | Builds a small app with tall, slow and short pages, and checks that a `#hash` link to another page lands on its target, that reload and Back restore the position, also from another document or with a list that takes 1.8 s, and that the user scrolling meanwhile wins. |
| `location-state.spec.ts` | Checks that `useLocation()` restores history state and the URL hash without a data request. Covers HTML that streams in late and a lazy panel that hydrates after the page. Effects run once when both state and hash are absent. |
| `csp-nonce.spec.ts` | Builds a small app under a nonce-only policy without `'strict-dynamic'`, and checks that the chunks a `<Link>` preloads carry the nonce and nothing is blocked. |
| `intl.spec.ts` | Builds a small app with `intl` configured, and checks that what QuickJS formats equals what the browser does, for non-canonical tags, `zh-TW`, two scripts of Serbian and calls without a locale. |
| `auth.spec.ts` | 302 and 403 on a cold load; the redirect and 403 frames on an SPA navigation. |
| `guard.spec.ts` | `useBeforeLeave` asks before leaving a dirty form, and a refused Back is rolled back. |
| `skew.spec.ts` | A `/_data` answer with another `X-Build-ID` makes the client load the page in full. |
| `skew-deploy.spec.ts` | Builds a small app three times with different chunks and swaps the binaries on one port. A click loads the new build in full with its query and hash, whichever of the chunk's 404 and the `/_data` headers comes first. A newer click wins, a chunk that fails without a deploy is an error, and a page stuck on the old build loads once, with `sessionStorage` blocked too. A page left open across two deploys loads each build, a full load that was redirected doesn't count as one of its destination, and a deploy found while a leave prompt for Back is open, or after it was refused, loads the page that asked. |
| `hydrated.spec.ts` | Builds a copy of examples/tailwind that calls `createHydrated()` and `<ClientOnly>` in its root layout, a nested layout, a page and a leaf component, and checks that the production binary's pages hydrate around them. |
| `capability-hooks.spec.ts` | Builds a copy of examples/tailwind with `defineClientCapability` hooks, and checks that search changes and `revalidate()` neither reconnect `subscribe` nor hand `hydrate` an old value, on a cold load and after a navigation. |
| `trailing-slash.spec.ts` | Starts servers with each `TRAILING_SLASH` policy: cold loads, server-rendered links, hydration, navigation, Back and Forward agree on the slash. |
| `before-leave.spec.ts` | Builds a small app with leave listeners, and checks that two search writes in one click both apply, that a page guards a drawer the layout renders after it on a cold load, and that a link clicked while a prompt for Back is open leaves the URL, the page and the history index agreeing whatever the prompts answer, as does a refused Back to an entry whose state other code dropped. |
| `view-context.spec.ts` | Builds a small app with a drawer in `?p=`, and checks that the drawer gets its own tenant and data on a cold load, whether its path is raw or escaped, that `revalidate(path)` finds a page or drawer by either spelling, and that a view Go doesn't know of shows its fallback until its own tenant is in, or the status or failure its load ends with. |
| `data-cache.spec.ts` | Builds a small app whose loaders fail when told to, and checks that a failed page or preload asks Go again, that a sibling route loads a shared layout again after it failed, and that a cached sibling keeps the layout's newer data. |
| `preload.spec.ts` | Builds a small app and runs it under `vite` too. A click makes no second `/_data` request after a hover, whether or not the route's chunk was in, with unsorted query keys or a param no loader reads, and the page never shows what middleware made of another link's query. Nor does it show what middleware made of the first page's query for a drawer in `?p=`, once it goes to the path the drawer had. A drawer whose chunk fails to load shows once, whether a retry gets the chunk or none does, and leaves nothing behind when it closes. A `.client.tsx` component one page preloaded or showed renders on another without its fallback, and an edit reaches both. |
| `not-found-context.spec.ts` | Builds a small app whose `not-found.tsx` has middleware of its own and reads its value unguarded, type-checks it, and checks that the page shows when a loader returns `ErrNotFound`: on cold loads, after the shell, in a drawer and on SPA navigations. While `/_data` is asked for that middleware's late redirect or status, the `<Loading>` fallback stays, and a bare status then takes the place of a layout still waiting for data. |
| `late-loaders.spec.ts` | Builds a small app whose loaders answer after the shell: `status()` agrees with `data()` after hydration, a required failure keeps the `<Loading>` fallback until `error.tsx` or `not-found.tsx` takes over, and an optional one is in the HTML. A `head` that reads such loaders has every tag in the shell, with scripts off and through hydration, while a slower loader still streams, and a failure of one sets the status. A `head` that throws once its optional loader fails leaves a 200 without its tags and a line in the log, and one that throws without waiting answers 500. |
| `abort-signal.spec.ts` | Builds a small app of `AbortSignal` probes, and checks that the server's HTML and a client render agree: `AbortSignal.any()` signals nothing refers to still fire, nested signals read as aborted inside the source's listener, and `{ signal }` listeners are gone before it runs. |
| `loader-timing.spec.ts` | Builds a small app whose loaders finish a second apart, and checks that a navigation stays `loading` until the last one, and that `retry()` and `revalidate()` keep every value until its new one arrives. Revalidating during navigation loads the destination again. With the next page's chunk held back, a shared layout keeps its data without another request, and a late redirect is still followed. |
| `tailwind.spec.ts` | Starts examples/tailwind itself, on free ports. In production the page links the hashed stylesheet, served immutable, and is styled with scripts blocked; styles hold across SPA navigations and the 404 page. An unknown project answers 404 with `not-found.tsx`, hydrates without a `/_data` request, and shows the same page on an SPA navigation. Under the Vite dev server the server-rendered `<head>` links `/src/app.css?direct` and the page paints styled before any script runs. |
| `dev-server.spec.ts` | Writes small apps to `.apps/` and starts `vite` on each with a cold dependency cache, in front of the examples/tailwind dev binary. `<Show>` hydrates; the first visit loads the page once; modules and stylesheets outside `src/` load from Vite's port and Go's. Clicking a file in Vite's error overlay asks for its absolute path and position, for a failed server render and for a compile error, while the page and Go's log show paths from the app root. |
| `dev-assets.spec.ts` | Runs `vite` in front of a Go server with redirects and rewrites, with and without `base: "/_client/"`, on both ports. Imported images load on a cold visit, keep their URL through hydration and match a client render; `public/` files follow production's rules; the dev error page shows its overlay. |
| `dev-links.spec.ts` | Runs `vite` in front of a Go server with the `redirect` and `always` trailing-slash policies. On every page, `<Link>` and `href()` have canonical URLs for the app's other routes and the active link is marked, for a static `/café` route too, with scripts off, after hydration and after a click. `useBeforeLeave(listener, { view })` guards a peek from inside and outside it without a console warning. |
| `intl-formatting.spec.ts` | Builds a small app with `@lunarhue/gosolid-intl` and one without, and runs the first under `vite` too. The dates, invalid dates, typed arrays and date ranges it server-renders match what the browser gives for the same expressions, and hydration keeps them. Firefox has other patterns for Japanese ranges, so there it compares only their numbers and years. |

On NixOS, run Playwright from the FHS shell so the downloaded browsers find their libraries:

```sh
nix develop .#e2e
```
