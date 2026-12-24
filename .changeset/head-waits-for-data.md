---
"@lunarhue/gosolid": patch
---

The server now waits for loaders read by `head` before sending the first HTML, so titles, meta tags and links have their loaded values. This can delay the first response and skip the loading fallback for those values. A required loader failure can now return 404 or 500 before streaming starts. Other loaders still stream as before.
