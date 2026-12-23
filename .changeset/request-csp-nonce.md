---
"@lunarhue/gosolid": minor
---

Use a per-response CSP nonce for hydration, streamed scripts and module entries. Supply one from Go middleware or enable automatic generation with `gosolid.WithCSPNonce()`. Custom documents receive it as `props.nonce`.
