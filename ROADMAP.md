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

### `0.1.2` — Typegen & Pure-Go Build Compatibility
- [ ] Fix generated layout `$types` importing `JSX` from `solid-js` (which Solid 2 doesn't export) — `#120`
- [ ] Guard `go/engine/quickjs` with `//go:build cgo` (or isolate in submodule) for `CGO_ENABLED=0` consumers — `#123`
- [ ] Add CLI bin to emit `.gosolid/types` and ship `virtual:gosolid/*` ambient types from `@lunarhue/gosolid-vite` — `#124`

### `0.1.3` — Layouts & Head Ergonomics
- [ ] Expose matched page's `meta` to layouts — `#119`
- [ ] Support `head.titleTemplate` on root and layout routes — `#125`

### `0.1.4` — Routing & Navigation Ergonomics
- [ ] Support optional catch-all routes (`[[...slug]]`) alongside existing `[...slug]` catch-alls — `#122`
- [ ] First-class search updates in `navigate()` and `<Link>` (`to: "."` and functional search updater) — `#126`
- [ ] Improve `guardLeave` ergonomics so block vs allow polarity cannot be accidentally inverted — `#127`

### `0.1.5` — Generic Multi-View Composition
- [ ] Expose route matcher (`Meta` + `ParentPath`) to `ResolveViews` for generic multi-view composition — `#121`
- [ ] Provide generic `createQueryViewHistory(parentHistory, param)` for URL-synced secondary views — `#128`

### `0.2.0` — Out-of-Process SSR, Topologies & Prod Proxying
- [x] Out-of-process SSR worker transport (`go/runtime/ipc`) for `CGO_ENABLED=0` / FIPS Go binaries — `#129`
- [ ] `create-gosolid` server topology selection (`all-in-one` single Go binary vs `split-api` connected to a separate Go API), file-backed `addons/` directory, and `air` live-reload add-on — `#97`
- [x] First-class Go `WithProxy` / `WithRedirect` / `WithRewrite` helpers so `/api/*` proxying and redirects have a single source of truth across both dev and prod — `#161`
- [ ] Dev server PID tracking, stale-orphan cleanup & `gosolid stop` command — `#111`

### `0.3.0` — Routing & Production Completeness
- [x] Trailing-slash policy (`redirect` / `always` / `preserve`) set once in Go with `WithTrailingSlash` and followed by the client router — `#190`
- [x] Cold-SSR `not-found.tsx` / `error.tsx` rendering when Go loaders return `ErrNotFound` or errors (in addition to HTTP status codes) — `#191`
- [x] CSP nonce support (`<Scripts>`, Solid `<HydrationScript>` and streamed scripts) — `#192`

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
