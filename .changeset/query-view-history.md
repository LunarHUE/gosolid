---
"@lunarhue/gosolid": patch
---

Add `createQueryViewHistory(parent, param)` to `@lunarhue/gosolid/router`, a `RouterHistory` whose entries live in one query param of another history, for a drawer or inspector at `?p=/details/42` beside the page. Push, replace and `close()` change only that param, so other params, the hash and Back and Forward keep working, and a value that isn't a safe same-origin path leaves the view closed. A `<RouterView>` over a closed history renders and loads nothing but stays registered, so `<Link view>`, `navigate({ view })` and `useBeforeLeave({ view })` can open and guard it. `RouterHistory` gets an optional `closed()` for this, and `router.view(name)` is now reactive, so a link rendered before the view it names updates once that view mounts.
