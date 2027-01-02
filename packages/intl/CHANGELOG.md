# @lunarhue/gosolid-intl

## 0.4.0

No changes in this release.

## 0.3.6

### Patch Changes

- [#412](https://github.com/LunarHUE/gosolid/pull/412) [`4bb66e4`](https://github.com/LunarHUE/gosolid/commit/4bb66e47d840ed7d8b91a54912915e8b86f98d70) Thanks [@tristendillon](https://github.com/tristendillon)! - A `defaultTimeZone` that is invalid, or that `timeZones` has no data for, now fails the build instead of the server's startup. The SSR error for a time zone without data names the zone and suggests `timeZones: "all"`. The docs now cover `defaultTimeZone`, the zones `"golden"` leaves out, and more formatting differences from browsers.

## 0.3.5

### Patch Changes

- [#373](https://github.com/LunarHUE/gosolid/pull/373) [`26c81e0`](https://github.com/LunarHUE/gosolid/commit/26c81e07c526b248223855611ef931974b9dcc98) Thanks [@tristendillon](https://github.com/tristendillon)! - The README now says that Thai and Persian dates render in the Gregorian calendar during SSR even when no `calendar` is set, while browsers use the Buddhist and Persian calendars. Pass `th-u-ca-gregory` or `fa-u-ca-gregory` to get Gregorian dates on both sides, or render the dates with `<ClientOnly>`.

- [#373](https://github.com/LunarHUE/gosolid/pull/373) [`26c81e0`](https://github.com/LunarHUE/gosolid/commit/26c81e07c526b248223855611ef931974b9dcc98) Thanks [@tristendillon](https://github.com/tristendillon)! - The README now says that `toLocaleUpperCase()` and `toLocaleLowerCase()` ignore their locale during SSR, which gives wrong letters in Turkish, Azerbaijani and Lithuanian. Change case in a Go loader for those languages.

## 0.3.4

### Patch Changes

- [#365](https://github.com/LunarHUE/gosolid/pull/365) [`e682d46`](https://github.com/LunarHUE/gosolid/commit/e682d465323c87a01bec992d1937cca50c853b38) Thanks [@tristendillon](https://github.com/tristendillon)! - Server-rendered `Intl` output now matches the browser for more locales:
  
  - `zh-TW`, `zh-HK`, `pa-PK`, `sr-ME` and other regions load data in their own script instead of rendering English or the wrong script. Plural rules follow.
  - `locales` and `defaultLocale` accept any valid BCP 47 spelling, so `en-gb` and `de-CH-u-nu-latn` load `en-GB` and `de-CH`. An invalid tag, such as `en_US` or `en-`, now always fails the build. Some used to load the base language.
  - `ListFormat`, `RelativeTimeFormat` and `DisplayNames` use `defaultLocale` instead of the first entry in `locales`. The default locale's own data is always bundled, so `en-US` no longer formats as a bundled `en-GB`.
  - Bundling `sr-Latn` beside `sr` no longer turns `sr-RS` Latin. The same goes for `bs`, `uz` and `az`.

- [#366](https://github.com/LunarHUE/gosolid/pull/366) [`2b812be`](https://github.com/LunarHUE/gosolid/commit/2b812befa8b811eea056af2a6414bc3bd0aa8304) Thanks [@tristendillon](https://github.com/tristendillon)! - `Intl.DateTimeFormat`'s `formatRange()` and `formatRangeToParts()` show both years when a range of a month and day crosses a year boundary, as browsers do. "Jul 1, 2026 – Feb 3, 2027" used to render as "Jul 1 – Feb 3" on the server.
  
  Upgrade the Go module too. QuickJS now fills in the default date and time fields for `Date.toLocaleString()` and its date-only and time-only variants. Invalid dates return `"Invalid Date"`. Typed arrays pass the locale and formatting options to each element.

- [#363](https://github.com/LunarHUE/gosolid/pull/363) [`44d3a2c`](https://github.com/LunarHUE/gosolid/commit/44d3a2cf133635a69d974a3e9e7d3f2f59811e6e) Thanks [@tristendillon](https://github.com/tristendillon)! - The READMEs now say that `@lunarhue/gosolid-intl` does not include `Intl.Collator`, so `localeCompare()` sorts in code-unit order during SSR. That can differ from the browser's order and make clicks in a hydrated list select the wrong item. Sort in a Go loader and render that order in the client.
  
  Upgrade the Go module too. Its `localeCompare()` warning now explains this instead of telling you to enable `@lunarhue/gosolid-intl`.

## 0.3.3

No changes in this release.

## 0.3.2

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.4

No changes in this release.

## 0.2.3

No changes in this release.

## 0.2.2

No changes in this release.

## 0.2.1

No changes in this release.

## 0.2.0

### Minor Changes

- [#154](https://github.com/LunarHUE/gosolid/pull/154) [`f525b02`](https://github.com/LunarHUE/gosolid/commit/f525b02f7b7831450b316ac4a88f91938439b80d) Thanks [@tristendillon](https://github.com/tristendillon)! - Introduce the opt-in `@lunarhue/gosolid-intl` package and `gosolid({ intl: { locales, defaultLocale, timeZones, defaultTimeZone, extras } })` Vite plugin option to bundle per-locale FormatJS ECMA-402 `Intl` polyfills and time zone data into `ssr.js` while keeping Go binaries free of ICU.
