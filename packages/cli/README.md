# @lunarhue/gosolid-cli

The [GoSolid](https://github.com/LunarHUE/gosolid) CLI from npm, so a
JavaScript project can run `gosolid gen` and `gosolid stop` without a Go install for the CLI
itself. Building the app's server still needs Go.

```sh
bun add -d @lunarhue/gosolid-cli
bunx gosolid gen
```

The package is a small Node script. The binary comes from one optional
dependency per platform, and your package manager installs only the one that
matches your machine:

| Platform      | Package                              |
| ------------- | ------------------------------------ |
| macOS arm64   | `@lunarhue/gosolid-cli-darwin-arm64` |
| macOS x64     | `@lunarhue/gosolid-cli-darwin-x64`   |
| Linux arm64   | `@lunarhue/gosolid-cli-linux-arm64`  |
| Linux x64     | `@lunarhue/gosolid-cli-linux-x64`    |
| Windows arm64 | `@lunarhue/gosolid-cli-win32-arm64`  |
| Windows x64   | `@lunarhue/gosolid-cli-win32-x64`    |

The Linux binaries are static, so they run on glibc and musl alike.

`gosolid` looks for the binary in this order:

1. `GOSOLID_BINARY_PATH`, if set.
2. The platform package.
3. `gosolid` on `PATH`, outside `node_modules/.bin`.

It passes its arguments through and exits with the binary's exit code.

On macOS and Linux, a `SIGINT`, `SIGTERM` or `SIGHUP` sent to the wrapper alone
reaches the binary too, so stopping the wrapper's PID stops `gosolid gen
--watch`. The wrapper gives the binary 250 ms to exit first, because Ctrl-C in
a terminal already signals both. Nothing can forward `SIGKILL`, and on Windows
killing the wrapper leaves the binary running.

If none of those has it, the error says why. The usual cause is an install
that skipped optional dependencies (`npm --omit=optional`, or a lockfile
written on another platform). You can also install the binary yourself:

```sh
go install github.com/lunarhue/gosolid/go/cmd/gosolid@latest
```

or download it from the
[GitHub releases](https://github.com/LunarHUE/gosolid/releases).
