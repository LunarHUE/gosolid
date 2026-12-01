---
"@lunarhue/solidgo": minor
---

`<RouterView>` puts every level of a route, each layout and the page, in the error boundary of its `error.tsx`, not only the page. `ClientRoute.errorLevels` says which level each of `errors` wraps; an `error.tsx` sits below its own folder's layout, so a crash in a page or nested layout renders the nearest error module inside the layouts above it. Without `errorLevels`, every error module wraps the page, as before. A boundary of a layout that `skipLayout` leaves out moves to the first level the view renders. `RouteErrorProps` gains `params`, and `reset()` now loads the route's failed data keys again before it renders the boundary's content again.
