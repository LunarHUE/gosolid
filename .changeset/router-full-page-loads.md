---
"@lunarhue/gosolid": patch
---

Cancelling the browser's "Leave site?" prompt when a new build loads a page in full keeps the URL on the page on screen, and `revalidate()` rejects instead of resolving without new data. A `useBeforeLeave` listener that agreed to a navigation is no longer followed by a second prompt from the browser. A middleware or loader redirect to a path no route matches, such as a plain Go handler's `/signin`, loads that page in full instead of showing a blank or not-found page. A `<Link preload="viewport">` preloads its new target when its params change. With the matching Go release, a `<Link>` also opens every page URL within `Limits.MaxURLLength`, which used to answer 414 when the URL had many escaped characters.
