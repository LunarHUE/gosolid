---
"@lunarhue/gosolid": patch
---

The docs of `useRouter().revalidate(path)` now say how to spell the path. Spaces and non-ASCII characters work raw or percent-encoded, so `"/items/" + props.params.id` finds `/items/two%20words`. A param that can hold `/`, `?`, `#` or `%` has to be encoded, as `href()` does.
