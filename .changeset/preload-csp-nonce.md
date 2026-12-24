---
"@lunarhue/gosolid": patch
---

Chunks that a `<Link>` preloads now carry the CSP nonce, so a `script-src 'nonce-...'` policy without `'strict-dynamic'` no longer blocks them. `<Head />` writes the nonce into `<meta property="csp-nonce">`, where Vite looks for it. If you added that tag to your own `Document`, you can remove it.
