# Roadmap to v1.0

GoSolid follows a milestone roadmap leading to an **API freeze at `0.7.0`** and a stable **`1.0.0`** release.

## Milestones

### `0.1.0` — First Public Alpha
- [x] Unified route authoring (`defineRoute({ meta, search, data, head })`, discriminated `HeadMeta`/`HeadLink`, `query()` ref helper) — `#94`
- [x] Agent DX: lean, SOT-pointing `skills/gosolid/SKILL.md` (repo root + bundled in npm package), root `ERRORS.md` with `GSnnn` error codes, and CI drift check — `#95`
- [x] Project-wide rename to `gosolid` / `GoSolid` (`@lunarhue/gosolid`, `@lunarhue/gosolid-vite`, `@lunarhue/create-gosolid`, `github.com/lunarhue/gosolid/go`) — `#96`
- [x] Sane `size-limit` headroom margins (real tree-shaking/bloat regression guards rather than tight byte tripwires)
- [x] Build & dev performance fixes: dev 503 fix, parallel `routes.json`, `-ldflags=-s -w`, 2 MiB QuickJS stack, minified prod `dist/ssr.js`, on-demand per-route dev SSR — `#102`, `#104`, `#105`
- [x] Distribution & CLI packaging: Nix flake package, cross-platform GitHub Release binaries, multi-stage Docker recipe, `@lunarhue/gosolid-cli` npm wrapper — `#101`
- [x] Pre-release DX polish (`.gosolid/capabilities.gen.d.ts`, `go.gen` object config, clean dev error logs & restart proxy fix) — `#110`
- [ ] First published npm packages (`0.1.0`) and Go module tag (`go/v0.1.0`)

### `0.2.0` — Topologies & Prod Proxying
- [ ] `create-gosolid` server topology selection (`all-in-one` single Go binary vs `split-api` connected to a separate Go API), file-backed `addons/` directory, and `air` live-reload add-on — `#97`
- [ ] First-class Go `WithProxy` / `WithRedirect` / `WithRewrite` helpers so `/api/*` proxying and redirects have a single source of truth across both dev and prod
- [ ] Dev server PID tracking, stale-orphan cleanup & `gosolid stop` command — `#111`

### `0.3.0` — Routing & Production Completeness
- [ ] Trailing-slash policy (`Strip` / `Keep` / `Redirect`) consistent across Go and the client router
- [ ] Optional catch-all routes (`[[...slug]]`) alongside existing `[...slug]` catch-alls
- [ ] Cold-SSR `not-found.tsx` / `error.tsx` rendering when Go loaders return `ErrNotFound` or errors (in addition to HTTP status codes)
- [ ] CSP nonce support (`<Scripts>` and Solid `<HydrationScript>`)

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
