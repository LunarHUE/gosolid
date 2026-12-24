---
"@lunarhue/gosolid": patch
---

`createHydrated()` and `<ClientOnly>` no longer break hydration on a cold load. The server skipped a hydration id the client took, so the markup after the call stayed unhydrated: buttons did nothing, and in a root layout every `<Link>` loaded the page in full.
