---
"@lunarhue/gosolid": patch
---

Clicking a link to a route whose chunk a deploy replaced now always loads the new build. Before, the old page stayed under the new URL when the chunk's 404 came before the `/_data` headers. A chunk that fails to load while the server still runs the same build is reported as an error, as before.
