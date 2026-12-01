---
"@lunarhue/solidgo": patch
---

Restore the scroll position on Back and Forward even when the router renders the page after the history moved. The scroll manager used to set the saved offset at once, while the shorter page was still showing, so it stopped at that page's end. It now sets it again each frame, for up to a second, until the page is long enough, and stops if anything else scrolls first.
