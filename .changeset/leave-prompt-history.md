---
"@lunarhue/gosolid": patch
---

Leave listeners no longer lose writes or put the URL on the wrong page. Two search param writes in a row both apply while a `useBeforeLeave` listener is registered. `useBeforeLeave(listener, { view })` works on a cold load when the layout renders that view after the page. A link clicked while an async prompt for Back is open returns the browser to the current page first, so the URL, the page and later Backs agree whatever the prompts answer. A refused Back to an entry whose `history.state` other code dropped is undone too.

`RouterHistory` has a new optional method, `update`, which search param writes use. A wrapper such as `{ ...history, replace }` copies it, so those writes skip the wrapper's own `push` and `replace`. Wrap `update` too, or leave it out.
