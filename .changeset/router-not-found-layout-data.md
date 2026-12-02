---
"@lunarhue/gosolid": patch
---

Load layout data for the not-found route. A path nothing matched rendered the not-found page inside its layouts without their `data`, so a layout reading `props.data` failed the render with a 500. The server entry and the router now load those layouts' keys like any other route's.
