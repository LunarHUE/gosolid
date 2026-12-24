---
"@lunarhue/gosolid": patch
---

The server now waits for loaders read by `head` before sending the first HTML, so titles, meta tags and links have their loaded values. This can delay the first response and skip the loading fallback for those values. Loaders `head` doesn't read still stream if they are slower.

This can change a page's status. Any required loader of the page that fails during that wait now sets it to 404 or 500, or the status the loader returned, even if `head` doesn't read that loader. Before, the page could already be on its way with a 200. If `head` itself throws after waiting, for example on a missing `optional()` value, the page goes out without its head tags and the server logs the error.
