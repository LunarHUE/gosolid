---
"@lunarhue/gosolid-intl": patch
---

The README now says that Thai and Persian dates render in the Gregorian calendar during SSR even when no `calendar` is set, while browsers use the Buddhist and Persian calendars. Pass `th-u-ca-gregory` or `fa-u-ca-gregory` to get Gregorian dates on both sides, or render the dates with `<ClientOnly>`.
