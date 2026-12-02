---
"@lunarhue/gosolid-cli": minor
---

Add `@lunarhue/gosolid-cli`, which puts the `gosolid` binary on npm: `bunx gosolid gen` or `npx gosolid gen`. Each platform's binary is an optional dependency, `@lunarhue/gosolid-cli-<platform>-<arch>`, for macOS, Linux and Windows on x64 and arm64. `GOSOLID_BINARY_PATH` points it at a binary of your own, and without a platform package it runs `gosolid` from `PATH`.
