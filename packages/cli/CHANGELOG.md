# @lunarhue/gosolid-cli

## 0.3.3

No changes in this release.

## 0.3.2

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

No changes in this release.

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

- [#155](https://github.com/LunarHUE/gosolid/pull/155) [`0ef4244`](https://github.com/LunarHUE/gosolid/commit/0ef424407e4a41543679eaacfda2a544a8130569) Thanks [@tristendillon](https://github.com/tristendillon)! - The `go` option now records the running Go server in `.gosolid/tmp/server.pid`, and on start stops a server an earlier `vite` left behind (after `SIGKILL`, a closed terminal or a cancelled task), so the next run no longer fails with `bind: address already in use`. It checks that the recorded PID still runs `.gosolid/tmp/server` before it signals anything, so a PID the system gave to another program is left alone. The new `gosolid stop` command does the same from the command line: SIGTERM to the server's process group, SIGKILL after `--timeout` (5s). Both are Unix only.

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

No changes in this release.

## 0.1.0

### Minor Changes

- [#109](https://github.com/LunarHUE/gosolid/pull/109) [`90685cc`](https://github.com/LunarHUE/gosolid/commit/90685cc0fb08728021a7b32bbc33910073c29c23) Thanks [@tristendillon](https://github.com/tristendillon)! - Add `@lunarhue/gosolid-cli`, which puts the `gosolid` binary on npm: `bunx gosolid gen` or `npx gosolid gen`. Each platform's binary is an optional dependency, `@lunarhue/gosolid-cli-<platform>-<arch>`, for macOS, Linux and Windows on x64 and arm64. `GOSOLID_BINARY_PATH` points it at a binary of your own, and without a platform package it runs `gosolid` from `PATH`.
