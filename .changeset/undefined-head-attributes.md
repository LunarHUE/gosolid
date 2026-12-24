---
"@lunarhue/gosolid": patch
---

An optional attribute set to `undefined` in `route.head`, such as `media: undefined` on a stylesheet, is left out in the browser as it is on the server. It used to become `media="undefined"`, which turned the stylesheet off.
