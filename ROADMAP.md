# Roadmap to v1.0

GoSolid follows a milestone roadmap leading to an **API freeze at `0.7.0`** and a stable **`1.0.0`** release.

## Milestones

### `0.1.0` — First Public Alpha *(Released)*
- [x] Unified route authoring (`defineRoute({ meta, search, data, head })`, discriminated `HeadMeta`/`HeadLink`, `query()` ref helper) — `#94`
- [x] Agent DX: lean, SOT-pointing `skills/gosolid/SKILL.md` (repo root + bundled in npm package), root `ERRORS.md` with `GSnnn` error codes, and CI drift check — `#95`
- [x] Project-wide rename to `gosolid` / `GoSolid` (`@lunarhue/gosolid`, `@lunarhue/gosolid-vite`, `@lunarhue/create-gosolid`, `github.com/lunarhue/gosolid/go`) — `#96`
- [x] Sane `size-limit` headroom margins (real tree-shaking/bloat regression guards rather than tight byte tripwires)
- [x] Build & dev performance fixes: dev 503 fix, parallel `routes.json`, `-ldflags=-s -w`, 2 MiB QuickJS stack, minified prod `dist/ssr.js`, on-demand per-route dev SSR — `#102`, `#104`, `#105`
- [x] Distribution & CLI packaging: Nix flake package, cross-platform GitHub Release binaries, `@lunarhue/gosolid-cli` npm wrapper — `#101`
- [x] Pre-release DX polish (`.gosolid/capabilities.gen.d.ts`, `go.gen` object config, clean dev error logs & restart proxy fix) — `#110`
- [x] First published npm packages (`0.1.0`) and Go module tag (`go/v0.1.0`)

### `0.1.1` — Security Hardening & Dedicated Fuzz CI *(Released)*
- [x] Separate Go fuzz CI workflow (`.github/workflows/fuzz.yml`) and local `bun run test:fuzz` lane
- [x] QuickJS & CGO hardening: fix thread exhaustion (`LockOSThread`) & `ulimit -s unlimited` stack SIGSEGV, watchdog-armed recycle + panic cleanup, prelude hardening, `MaxFetchesPerRender`, slow-reader `hostWrite` decoupling, C hardening flags — `#114`
- [x] Core security hardening: `//go:build gosolid_dev` dev proxy + header stripping, Go-resolved SSR `__goFetch(view, key)`, split `Middleware[R, S, C]`, `/_data` middleware ordering & log scrubbing, real Solid XSS escaping test — `#115`
- [x] Published npm packages (`0.1.1`) and Go module tag (`go/v0.1.1`)

### `0.1.2` — Type generation and pure-Go builds *(Released)*
- [x] Generate layout `$types` with the Solid 2 JSX import ([#120](https://github.com/LunarHUE/gosolid/issues/120)).
- [x] Guard QuickJS with the `cgo` build tag so pure-Go consumers can build with `CGO_ENABLED=0` ([#123](https://github.com/LunarHUE/gosolid/issues/123)).
- [x] Generate `.gosolid/types` with `gosolid-vite types` and ship declarations for `virtual:gosolid/*` ([#124](https://github.com/LunarHUE/gosolid/issues/124)).

### `0.1.3` — Go development tooling *(Released)*
- [x] Fall back to source type checking when the Go toolchain produces newer export data ([#138](https://github.com/LunarHUE/gosolid/pull/138)).
- [x] Watch the Go app's dependency graph for development and code generation ([#139](https://github.com/LunarHUE/gosolid/pull/139)).

### `0.1.4` — Layouts and page titles *(Released)*
- [x] Expose the matched page's `meta` to layouts ([#119](https://github.com/LunarHUE/gosolid/issues/119)).
- [x] Support `head.titleTemplate` on root and layout routes ([#125](https://github.com/LunarHUE/gosolid/issues/125)).

### `0.1.5` — Routing and navigation *(Released)*
- [x] Support optional catch-all routes such as `[[...slug]]` ([#122](https://github.com/LunarHUE/gosolid/issues/122)).
- [x] Update search parameters through `navigate()` and `<Link>` with `to: "."` and functional updates ([#126](https://github.com/LunarHUE/gosolid/issues/126)).
- [x] Add `beforeLeave` with `event.preventDefault()` and deprecate `guardLeave` ([#127](https://github.com/LunarHUE/gosolid/issues/127)).

### `0.1.6` — Multiple views *(Released)*
- [x] Expose route metadata and `ParentPath` through `App.Match` for use in `ResolveViews` ([#121](https://github.com/LunarHUE/gosolid/issues/121)).
- [x] Sync secondary views with the URL using `createQueryViewHistory(parentHistory, param)` ([#128](https://github.com/LunarHUE/gosolid/issues/128)).

### `0.2.0` — Server rendering and deployment *(Released)*
- [x] Run SSR in a separate worker through `go/runtime/ipc` for pure-Go servers ([#129](https://github.com/LunarHUE/gosolid/issues/129)).
- [x] Add `all-in-one` and `split-api` layouts to `create-gosolid`, with file-backed add-ons and optional Air live reload ([#97](https://github.com/LunarHUE/gosolid/issues/97)).
- [x] Share proxy, redirect and rewrite rules between development and production ([#161](https://github.com/LunarHUE/gosolid/issues/161)).
- [x] Track dev server processes, clean up orphaned servers and add `gosolid stop` ([#111](https://github.com/LunarHUE/gosolid/issues/111)).
- [x] Use the root layout for the app shell and custom `Document` ([#157](https://github.com/LunarHUE/gosolid/pull/157)).
- [x] Extend QuickJS with web globals, host extensions, pluggable crypto and a configurable clock ([#154](https://github.com/LunarHUE/gosolid/pull/154), [#164](https://github.com/LunarHUE/gosolid/pull/164), [#166](https://github.com/LunarHUE/gosolid/pull/166)).

### `0.2.1` — QuickJS compilation and releases *(Released)*
- [x] Raise the default compilation memory floor to 256 MiB and honor configured limits ([#169](https://github.com/LunarHUE/gosolid/pull/169)).
- [x] Support manual Go release builds and publish each Go tag separately ([#167](https://github.com/LunarHUE/gosolid/pull/167)).

### `0.2.2` — Route matching and dev logging *(Released)*
- [x] Align trailing-slash matching in Go and the client router ([#178](https://github.com/LunarHUE/gosolid/pull/178)).
- [x] Stop the dev console from forwarding Vite's own errors back to Vite ([#179](https://github.com/LunarHUE/gosolid/pull/179)).

### `0.2.3` — Route inputs and view queries *(Released)*
- [x] Resolve nested `param()` and `query()` bindings in client inputs and layout cache keys ([#182](https://github.com/LunarHUE/gosolid/issues/182)).
- [x] Give each view its own search parameters during SSR and hydration with `ViewRequest.Search` ([#183](https://github.com/LunarHUE/gosolid/issues/183)).

### `0.2.4` — Secondary view hydration *(Released)*
- [x] Preload all server-rendered views before hydration so lazy views keep focus and typed input ([#188](https://github.com/LunarHUE/gosolid/issues/188)).

### `0.3.0` — Routing and production support *(Implemented, unreleased)*
- [x] Let applications define typed capability reads for pages, layouts and `head` across SSR, hydration and navigation ([#184](https://github.com/LunarHUE/gosolid/issues/184)).
- [x] Turn default imports of `.client.tsx` components into client-only boundaries with `fallback` and `.preload()` ([#185](https://github.com/LunarHUE/gosolid/issues/185)).
- [x] Configure `redirect`, `always` or `preserve` once in Go with `WithTrailingSlash` for both the server and client router ([#190](https://github.com/LunarHUE/gosolid/issues/190)).
- [x] Render `not-found.tsx` or `error.tsx` for required loader failures. Keep `optional()` failures local to their reads ([#191](https://github.com/LunarHUE/gosolid/issues/191)).
- [x] Generate or accept a per-request CSP nonce for hydration, module scripts and streamed responses ([#192](https://github.com/LunarHUE/gosolid/issues/192)).

### `0.4.0`–`0.5.0` — Real-World Dogfooding
- [ ] Rewrite / PoC migrations of real production apps onto GoSolid
- [ ] Address ergonomic rough edges, performance bottlenecks, observability gaps, and edge cases surfaced by real usage

### `0.6.0` — Pre-Freeze Audit
- [ ] Trim `go/gosolid` and `go/engine/quickjs` public Go API to a deliberate, minimal allowlist
- [ ] Finalize `contract/` v1 wire format (`routes.json`, `/_data` NDJSON, error codes)
- [ ] Final audit of `ERRORS.md`, `skills/gosolid/SKILL.md`, and bundle budgets

### `0.7.0` — API Freeze (Beta)
- [ ] Public Go and TypeScript APIs frozen (no breaking changes through `1.0.0`)
- [ ] Reference production packaging recipes (multi-stage `Dockerfile`, Nix, CGO QuickJS cross-compile guide)
- [ ] Extended fuzzing soak and migration guides

### `0.8.0`–`0.9.0` — Release Candidates
- [ ] Bug fixes, security hardening, and documentation polish only

### `1.0.0` — Stable Release
- [ ] Long-term semver stability for `@lunarhue/gosolid`, `@lunarhue/gosolid-vite`, `@lunarhue/create-gosolid`, `@lunarhue/gosolid-cli`, and `github.com/lunarhue/gosolid/go`
