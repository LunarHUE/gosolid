---
"@lunarhue/gosolid-intl": patch
---

Server-rendered `Intl` output now matches the browser for more locales:

- `zh-TW`, `zh-HK`, `pa-PK`, `sr-ME` and other regions load data in their own script instead of rendering English or the wrong script. Plural rules follow.
- `locales` and `defaultLocale` accept any valid BCP 47 spelling, so `en-gb` and `de-CH-u-nu-latn` load `en-GB` and `de-CH`. An invalid tag, such as `en_US` or `en-`, now always fails the build. Some used to load the base language.
- `ListFormat`, `RelativeTimeFormat` and `DisplayNames` use `defaultLocale` instead of the first entry in `locales`. The default locale's own data is always bundled, so `en-US` no longer formats as a bundled `en-GB`.
- Bundling `sr-Latn` beside `sr` no longer turns `sr-RS` Latin. The same goes for `bs`, `uz` and `az`.
