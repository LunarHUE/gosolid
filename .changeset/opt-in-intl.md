---
"@lunarhue/gosolid-intl": minor
"@lunarhue/gosolid-vite": minor
---

Introduce the opt-in `@lunarhue/gosolid-intl` package and `gosolid({ intl: { locales, defaultLocale, timeZones, defaultTimeZone, extras } })` Vite plugin option to bundle per-locale FormatJS ECMA-402 `Intl` polyfills and time zone data into `ssr.js` while keeping Go binaries free of ICU.
