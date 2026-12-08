---
"@lunarhue/gosolid": patch
---

`navigate()` and `<Link>` take `.` as the route, which keeps the view's pathname and params and changes only its query or hash, and `search` can be a function of the current search: `<Link to="." search={(prev) => ({ ...prev, page: 2 })} />` or `navigate(".", { search: (prev) => ({ ...prev, tab: "logs" }), replace: true })`. `prev` has the params the page's schema reads, parsed, and the rest of the URL's params as strings, so unrelated params stay. Keys the function sets to `undefined`, `null` or `""` are left out. A route id takes an updater too, typed with that route's search. Named views work the same way through `view`. New exported types: `NavigateTo`, `NavigateArgs`, `NavigateHrefOptions`, `SearchUpdate` and `CurrentSearch`.
