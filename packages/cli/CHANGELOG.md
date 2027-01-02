# @lunarhue/gosolid-cli

## 0.4.0

### Minor Changes

- [#432](https://github.com/LunarHUE/gosolid/pull/432) [`ba5881a`](https://github.com/LunarHUE/gosolid/commit/ba5881ae1c2c287013e7afd626d94759d4379d3c) Thanks [@tristendillon](https://github.com/tristendillon)! - `cap()` is now `call()`, and the capability names around it are gone. There are no aliases, so rename them when you upgrade, together with the Go module:
  
  - Routes: `cap()` to `call()`, with the same arguments. In `routes.json` a data descriptor's `capability` is now `call`, so rebuild `dist`.
  - Types: `ServerCapabilities` to `ServerCalls`, `CapabilityName`, `CapabilityInput`, `CapabilityOutput`, `CapabilityNeedsInput`, `CapabilityWithoutInput` and `CapabilityRef` to `CallName`, `CallInput`, `CallOutput`, `CallNeedsInput`, `CallWithoutInput` and `CallRef`, and `CapInput` to `CallArg`.
  - Client hooks: `defineClientCapability`, `getClientCapability` and `clearClientCapabilities` to `defineCallHooks`, `getCallHooks` and `clearCallHooks`. `ClientCapabilityHooks`, `ClientCapabilityInput` and `ClientCapabilityOutput` to `CallHooks`, `CallHookInput` and `CallHookOutput`.
  - Codegen: `gosolid gen` writes `.gosolid/server.d.ts`. Delete the old `.gosolid/capabilities.gen.d.ts`, which `tsconfig.json` would otherwise still include.
  - Go: `NewCapability` to `NewRawLoader`, `App.Capabilities` to `App.Calls`, `CapabilityInfo` to `CallInfo`, `Kind` to `FuncKind`, `KindCapability` to `KindRawLoader`, and `ErrUnknownCapability` and `ErrUndeclaredCapability` to `ErrUnknownCall` and `ErrUndeclaredCall`. `*Loader` and `*Capability` are both `*Func` now, which the new `NewFunc` makes. The `Capability` fields of `DataDescriptor`, `ResolvedData` and `LoaderTiming` are `Call`, and log records use the key `call`.

## 0.3.6

No changes in this release.

## 0.3.5

### Patch Changes

- [#376](https://github.com/LunarHUE/gosolid/pull/376) [`d9db881`](https://github.com/LunarHUE/gosolid/commit/d9db881c3a146399fa662dec644b1d8ffd4c575e) Thanks [@tristendillon](https://github.com/tristendillon)! - On macOS and Linux, a `SIGINT`, `SIGTERM` or `SIGHUP` sent only to the npm wrapper now stops the `gosolid` binary it runs. `gosolid gen --watch` used to keep running after a script or supervisor stopped the wrapper's PID. The wrapper now also waits for the binary and exits with its code, so Ctrl-C on `gosolid gen --watch` exits 0 instead of ending the wrapper with `SIGINT`.

- [#376](https://github.com/LunarHUE/gosolid/pull/376) [`d9db881`](https://github.com/LunarHUE/gosolid/commit/d9db881c3a146399fa662dec644b1d8ffd4c575e) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen -h` now says which files `--watch` leaves out: `*_test.go` and anything in a folder named `.git`, `node_modules`, `.gosolid` or `dist`.

## 0.3.4

### Patch Changes

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` follows `encoding/json` when `MarshalText` has a pointer receiver. A loader that returns the value itself, or a map of values, sends the underlying struct, so its type is now that struct instead of `string`. If an app sends a Go struct both ways, it gets two interfaces, and the second takes its package name as a prefix, such as `Price` and `ModelsPrice`.
  
  If a field uses a string enum but Go encodes it as a number because its pointer-receiver `MarshalText` cannot run, generation now reports an error. Return a pointer to the containing struct to make the field addressable, or remove the string enum if the number is intended.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` picks promoted fields the way `encoding/json` does. The shallowest field wins a name conflict, a tagged field beats an untagged one at the same depth, and a tie drops the name. Fields promoted through an embedded pointer are now optional, because a nil pointer leaves them out of the JSON. That includes fields of a middleware rule. A rule field that a `nonnull` tag names must always be present, so it can't be promoted through an embedded pointer. Embed that struct by value.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` types loader inputs and middleware rules by how `encoding/json` decodes them. A type with `UnmarshalText` is a `string` and one with `UnmarshalJSON` is `unknown`, even without the matching `Marshal` method. A type with only `MarshalText` or `MarshalJSON` now takes its Go kind as input, which is what Go accepts. A struct whose input and output shapes differ gets an interface for each. The output keeps the plain name, and the input takes its package name as a prefix, or a number if another type has that name. A string type with `UnmarshalJSON` can still have a `gosolid:"enum=..."` tag. A map key in an input that is not a string or an integer needs `UnmarshalText`; `gosolid gen` reports one that only has `MarshalText`, which Go can't decode.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` types `*time.Time` as `string | null` instead of `unknown`, and adds the missing `| null` to `[]byte` and to pointers to types with a `MarshalText` method. A slice of bytes that have their own `MarshalText` or `MarshalJSON`, such as `[]Role` with `type Role uint8`, is now an array instead of `string`. Code that uses these values has to handle `null`.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` types a pointer to a scalar tagged `json:",string"` as `string | null`, and `json.Number` as `number`, to match the JSON `encoding/json` writes.

- [#359](https://github.com/LunarHUE/gosolid/pull/359) [`0b9dc94`](https://github.com/LunarHUE/gosolid/commit/0b9dc9499460ac59d588625772bda72448cde408) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` no longer crashes on a map, slice or array type that contains itself, such as `type Dir map[string]Dir`. It writes a recursive type alias named after the Go type.

- [#359](https://github.com/LunarHUE/gosolid/pull/359) [`0b9dc94`](https://github.com/LunarHUE/gosolid/commit/0b9dc9499460ac59d588625772bda72448cde408) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` no longer crashes on a struct that embeds itself, directly or through another struct. It writes the fields `encoding/json` encodes.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` writes one interface for a Go type in a cycle, such as `Team` with a `[]Member` whose `Member` has a `*Team`, even if an app uses both types on their own. It used to add a numbered or prefixed copy. A type that contains itself through another type also keeps its input and output shapes apart.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - When a Go type needs separate input and output interfaces, `gosolid gen` reserves existing names before naming the new shapes. For example, if two packages already export `Filter` and `ModelsFilter`, a new input shape gets `Filter2`.
  
  Check imports if you use recursive generic types. If 0.3.3 combined distinct instances into one interface, the generator can now emit two. The original name may refer to a different instance than before. Adding a new generic instance can still change names.
  
  A `gosolid:"enum=..."` tag still works on a type with `MarshalText` and its own `UnmarshalJSON`, and on a pointer to a type with `MarshalText`. The pointer type now includes `null`.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` ignores `json` tag names that `encoding/json` rejects, such as `json:"it's"`, and uses the Go field name instead. The tag's options still apply.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` no longer leaves out an embedded unexported struct that has a `json` tag name, such as ``inner `json:"meta"` ``. `encoding/json` encodes it under that name.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` accepts `uintptr` fields and map keys. It types the values as `number`, like the other integer types.

- [#367](https://github.com/LunarHUE/gosolid/pull/367) [`8fcbc8d`](https://github.com/LunarHUE/gosolid/commit/8fcbc8d8ca75e34c661144c71b4898205db62afe) Thanks [@tristendillon](https://github.com/tristendillon)! - `gosolid gen` types input and rule fields that Go can't decode as `never`. They are the fields of an embedded pointer to an unexported struct, such as ``*inner`` or ``*inner `json:"meta"` ``, where `encoding/json` fails or panics on any value, `null` included. Export the struct or embed it by value to accept the field.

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
