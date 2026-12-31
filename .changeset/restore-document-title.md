---
"@lunarhue/gosolid": patch
---

Navigating to a route without a title now puts back the document's own `<title>`, or clears it when `Document` has none, as a cold load of that route shows. `document.title` used to keep the previous route's title.
