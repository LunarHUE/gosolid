---
"@lunarhue/gosolid-intl": patch
---

Server-rendered `Intl` output now matches the browser for more locales:

- `zh-TW`, `zh-HK`, `pa-PK`, `sr-ME` and other regions load data in their own script instead of rendering English or the wrong script. Plural rules follow.
- `locales` and `defaultLocale` accept any valid BCP 47 spelling, so `en-gb` and `de-CH-u-nu-latn` load `en-GB` and `de-CH`.
- `ListFormat`, `RelativeTimeFormat` and `DisplayNames` use `defaultLocale` instead of the first entry in `locales`.
- Bundling `sr-Latn` beside `sr` no longer turns `sr-RS` Latin. The same goes for `bs`, `uz` and `az`.
