---
"@lunarhue/gosolid-intl": patch
"@lunarhue/gosolid-vite": patch
---

The READMEs now say that `@lunarhue/gosolid-intl` does not include `Intl.Collator`, so `localeCompare()` sorts in code-unit order during SSR. That can differ from the browser's order and make clicks in a hydrated list select the wrong item. Sort in a Go loader and render that order in the client.

Upgrade the Go module too. Its `localeCompare()` warning now explains this instead of telling you to enable `@lunarhue/gosolid-intl`.
