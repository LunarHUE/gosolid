---
"@lunarhue/solidgo-vite": minor
---

The package root now exports only the plugin (`solidgo`, named and default), its option types (`SolidGoPluginOptions`, `SolidGoGoOptions`, `SolidGoLogOptions`, `BuildOptions`, `ResolvedSolidGoOptions`, `SolidGoPluginApi`), `resolveOptions`, and the route helpers `scanRoutes`, `buildRouteManifest`, `serializeRouteManifest`, `generateRouteTypes` and `writeRouteTypes` with their types. The build, virtual-module, dev-server, Go supervisor, logger and client/server boundary internals are no longer exported. Nothing documented used them, and dropping them now, before 0.1, keeps them free to change.
