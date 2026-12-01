# End-to-end tests

Playwright specs that drive the compiled [examples/basic](../examples/basic) binary in Chromium.

From the repo root, after `bun install` and `bun run build`:

```sh
bunx playwright install chromium   # once
bun run e2e                        # builds examples/basic, then runs the suite
```

`bun run e2e` runs `solidgo build` in `examples/basic`, which writes `bin/server`. Playwright starts that binary on port 8787 (`E2E_PORT` changes it) and stops it afterwards. With the binary already built, `bun run --cwd e2e test` skips the build.

`E2E_BASE_URL=http://127.0.0.1:8080` points the suite at a server that is already running, and Playwright starts none. The version skew spec starts and restarts servers of its own, so it skips then. `E2E_BROWSER` picks `chromium` (the default), `firefox` or `webkit`.

| Spec | What it checks |
| --- | --- |
| `ssr.spec.ts` | The shell streams before the slow loader finishes; hydration makes no `/_data` request; `head` sets the title. |
| `navigation.spec.ts` | Links navigate over `/_data` NDJSON without a page load; search params; scroll restoration on Back. |
| `auth.spec.ts` | 302 and 403 on a cold load; the redirect and 403 frames on an SPA navigation. |
| `guard.spec.ts` | `guardLeave` asks before leaving a dirty form, and a refused Back is rolled back. |
| `skew.spec.ts` | A `/_data` answer with another `X-Build-ID` makes the client load the page in full. |

On NixOS, run Playwright from the FHS shell so the downloaded browsers find their libraries:

```sh
nix develop .#e2e
```
