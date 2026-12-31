---
"@lunarhue/gosolid": minor
"@lunarhue/gosolid-vite": minor
"@lunarhue/create-gosolid": minor
"@lunarhue/gosolid-cli": minor
---

`cap()` is now `call()`, and the capability names around it are gone. There are no aliases, so rename them when you upgrade, together with the Go module:

- Routes: `cap()` to `call()`, with the same arguments. In `routes.json` a data descriptor's `capability` is now `call`, so rebuild `dist`.
- Types: `ServerCapabilities` to `ServerCalls`, `CapabilityName`, `CapabilityInput`, `CapabilityOutput`, `CapabilityNeedsInput`, `CapabilityWithoutInput` and `CapabilityRef` to `CallName`, `CallInput`, `CallOutput`, `CallNeedsInput`, `CallWithoutInput` and `CallRef`, and `CapInput` to `CallArg`.
- Client hooks: `defineClientCapability`, `getClientCapability` and `clearClientCapabilities` to `defineCallHooks`, `getCallHooks` and `clearCallHooks`. `ClientCapabilityHooks`, `ClientCapabilityInput` and `ClientCapabilityOutput` to `CallHooks`, `CallHookInput` and `CallHookOutput`.
- Codegen: `gosolid gen` writes `.gosolid/server.d.ts`. Delete the old `.gosolid/capabilities.gen.d.ts`, which `tsconfig.json` would otherwise still include.
- Go: `NewCapability` to `NewRawLoader`, `App.Capabilities` to `App.Calls`, `CapabilityInfo` to `CallInfo`, `Kind` to `FuncKind`, `KindCapability` to `KindRawLoader`, and `ErrUnknownCapability` and `ErrUndeclaredCapability` to `ErrUnknownCall` and `ErrUndeclaredCall`. `*Loader` and `*Capability` are both `*Func` now, which the new `NewFunc` makes. The `Capability` fields of `DataDescriptor`, `ResolvedData` and `LoaderTiming` are `Call`, and log records use the key `call`.
