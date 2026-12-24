---
"@lunarhue/gosolid": patch
---

On a page served through Go's `WithRewrite`, `<Link to=".">` and links with a `search` updater now point at the browser's URL once the page hydrates, instead of keeping the rewritten path. `aria-current`, `data-active`, `activeClass` and `inactiveClass` follow the browser's URL too. Links keep their own classes even when those names also appear in the active or inactive class.
