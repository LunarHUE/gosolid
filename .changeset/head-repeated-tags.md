---
"@lunarhue/gosolid": patch
---

`route.head` keeps repeated `property` tags from the same `head`, such as several `og:image` tags, along with a `theme-color` for each `media` and `hreflang` alternates that share an `href`. Before, only the last one was rendered. Within one `head`, the last meta tag with the same `name` and `media`, or the same `http-equiv`, still wins. A deeper `head` still replaces its layouts' tags with the same `name`, `property` or `http-equiv`, and only those, so a page that sets `og:image` keeps its layout's `og:image:width`. If one `head` lists a property such as `og:title` twice and relied on the last one winning, remove the first.
