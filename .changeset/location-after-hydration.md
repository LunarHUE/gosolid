---
"@lunarhue/gosolid": patch
---

`useLocation().state` and `.hash` now show in the page after a reload or a cold load. The rendered text, attributes and `<Show>` used to keep the server's empty values, while event handlers saw the real ones. While the page hydrates, both are empty, as on the server, so a component that reads one once as it is created should read it in JSX, a memo, an effect or an event handler instead.
