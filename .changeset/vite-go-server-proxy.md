---
"@lunarhue/solidgo-vite": minor
---

Add the `goServer` option, which puts Vite in front of Go in dev. With `solidgo({ goServer: "http://127.0.0.1:8080" })` the app is opened on Vite's port: Vite serves its own paths (`/@vite/`, `/@fs/`, `/@id/`, `/src/`, `/node_modules/`, `/_client/`, `/__solidgo/`) and proxies every other request to Go, keeping the `Host` header. These are the paths Go's `SOLIDGO_DEV` proxy sends to Vite, so the two never forward a request back and forth. `goServerProxy` and `VITE_PATH_PREFIXES` are exported for custom setups.
