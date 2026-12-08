---
"@lunarhue/gosolid": patch
---

Add `history.beforeLeave(listener)` and `useBeforeLeave(listener, { when, view })` for leave guards. The listener blocks a navigation by calling `event.preventDefault()` and allows it by doing nothing, sync or async, and a boolean return is a type error, so the block and allow cases can't be swapped by accident. `useBeforeLeave` removes its listener when the component unmounts. `history.guardLeave` still works and is deprecated. A custom `RouterHistory` now needs a `beforeLeave` method too; a wrapper can forward it like `guardLeave`.
