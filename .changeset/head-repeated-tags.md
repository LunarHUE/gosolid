---
"@lunarhue/gosolid": patch
---

`route.head` keeps repeated tags from the same `head`, such as several `og:image` tags, a `theme-color` for each `media`, or `hreflang` alternates that share an `href`. Before, only the last one was rendered. A deeper `head` still replaces its layouts' tags with the same `name`, `property` or `http-equiv`. If one `head` lists the same tag twice and relied on the last one winning, remove the first.
