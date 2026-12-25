---
"@lunarhue/gosolid": patch
---

Clicking a link reuses the data its hover preloaded even if the route's chunk wasn't loaded yet and the link's query has unsorted keys or a param no loader reads. Before, the click asked `/_data` again. The first preload of a link with a query now loads the data after the chunk, which says which params the data reads.
