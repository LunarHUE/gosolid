---
"@lunarhue/gosolid-intl": patch
"@lunarhue/gosolid-vite": patch
---

A `defaultTimeZone` that is invalid, or that `timeZones` has no data for, now fails the build instead of the server's startup. The SSR error for a time zone without data names the zone and suggests `timeZones: "all"`. The docs now cover `defaultTimeZone`, the zones `"golden"` leaves out, and more formatting differences from browsers.
