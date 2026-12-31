---
"@lunarhue/gosolid": minor
---

`navigate.back()` goes back inside the nearest view when `navigate.canGoBack()` knows the entry before. After a direct load or a reload it replaces the entry with the destination you pass, else the page's new `route.back`, else its nearest layout's. A leave listener that blocks Back never triggers the fallback, and a query view keeps the page behind it. Destinations are checked against `RouteRegistry`, so an unknown route or a missing param fails to compile. Histories have a new optional `canGoBack()`. `Navigate` now has `back` and `canGoBack`, so a plain function no longer fits the type, as in a test's mock.
