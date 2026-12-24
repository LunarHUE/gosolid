---
"@lunarhue/gosolid": patch
---

`useNavigation().state()` and a view's `pending()` stay on until every loader of the new route has answered, not only the first. The page still shows each key as it arrives.
