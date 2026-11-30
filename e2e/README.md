# End-to-end tests

Playwright specs that drive a real SolidGo server in a browser.

There are no example apps to build yet, so the suite doesn't start a server. Start one yourself and point the suite at it:

```sh
bunx playwright install chromium
E2E_BASE_URL=http://127.0.0.1:8080 bun run --cwd e2e test
```

Without `E2E_BASE_URL` the specs skip. `E2E_BROWSER` picks `chromium` (the default), `firefox` or `webkit`.

On NixOS, run Playwright from the FHS shell so the downloaded browsers find their libraries:

```sh
nix develop .#e2e
```
