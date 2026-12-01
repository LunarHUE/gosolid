---
"@lunarhue/solidgo": minor
---

Add the router's own history. `createBrowserHistory` and `createMemoryHistory` return a `RouterHistory` that numbers each entry with `__idx` in `history.state`, keeping any state already there. `guardLeave` takes a sync or async guard that can block `push`, `replace`, Back and Forward; a blocked Back or Forward is undone with `history.go(previous - next)`, and while a guard is registered the browser asks before the tab closes. `createScrollManager` saves scroll positions per entry, restores them on Back and Forward, scrolls to the top or the `#hash` target on push, and has `disabled` and `shouldScroll` so a peek view can leave the page behind it alone. Its `onNavigate` option runs after each navigation, for focus and screen reader announcements.
