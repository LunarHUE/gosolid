# @lunarhue/gosolid-intl

Opt-in ECMA-402 `Intl` polyfills and per-locale CLDR / IANA time zone data for GoSolid's QuickJS SSR engine, powered by [FormatJS](https://formatjs.github.io/).

QuickJS ships without ICU so Go binaries stay small and statically linkable. Install this package only when your SSR bundle calls `Intl.DateTimeFormat`, `Intl.NumberFormat`, `Intl.PluralRules`, or locale-aware `toLocaleString()`. (For apps that only format a few values, formatting in a Go loader is faster and zero-overhead.)

## Usage

```sh
bun add @lunarhue/gosolid-intl
```

```ts
// vite.config.ts
import { gosolid } from "@lunarhue/gosolid-vite";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [
    gosolid({
      intl: {
        locales: ["en", "de"],
        defaultLocale: "en",
        timeZones: "golden", // "golden" (default) | "all" | false
      },
    }),
    solid({ ssr: true }),
  ],
});
```

## Differences from browsers

`toLocaleString()`, `toLocaleDateString()` and `toLocaleTimeString()` fill in the same default fields as a browser and return `"Invalid Date"` for an invalid date. Typed arrays pass their locale and options to each element. A `formatRange()` of a month and day shows both years when it crosses a year boundary. FormatJS can show years that browsers omit if you request an era, or if you request minutes or a day period without an hour.

`toLocaleDateString()` throws a `TypeError` for `timeStyle`, and `toLocaleTimeString()` for `dateStyle`, as in browsers. Uncaught during a server render, it fails the page with a 500. Use `toLocaleString()` for both styles.

Only the Gregorian and ISO 8601 calendars are available. FormatJS formats any other `calendar` option or `-u-ca-` locale extension, such as `buddhist` or `hebrew`, as Gregorian dates, so the month, day and year can all differ from the browser's. It logs no warning.

This also affects locales whose default calendar isn't Gregorian, with no option set. For July 1, 2026, `toLocaleDateString("th")` gives `1/7/2026` on the server and `1/7/2569` in a browser, and `fa` differs the same way. If you want Gregorian dates, ask for `th-u-ca-gregory` or `fa-u-ca-gregory`, and both sides use that calendar. Otherwise render the dates with `<ClientOnly>`.

FormatJS and the browser can carry different CLDR versions, so a string may still differ in its spaces or punctuation, for example a narrow no-break space before `PM`. `Intl.DateTimeFormat.prototype.formatRange()` also differs when the options leave out the day or the month, such as `{ day: "numeric" }` or `{ month: "short", hour: "numeric" }`. Browsers add the missing date fields there and FormatJS doesn't, so ask for the fields you want to see.

When you request seconds without an hour, FormatJS can render `00:00` where browsers render `0`. Japanese date ranges with a time zone name can also use a different pattern.

## Locales

`locales` takes any valid BCP 47 tag. `en-gb` loads `en-GB`, and an extension such as `-u-nu-latn` is dropped when picking data. You can still pass it to a constructor. An invalid tag such as `en_US` fails the build.

A region without data of its own uses the data in its script, so `zh-TW` loads Traditional Chinese (`zh-Hant`) and `sr-ME` loads Latin Serbian. List every script you format in. With only `zh` bundled, a request for `zh-TW` gets `defaultLocale`.

When you bundle two scripts of a language, such as `sr` and `sr-Latn`, `sr-RS` stays in Cyrillic whatever the order of `locales`. Some constructors may need additional locale files. For example, `sr-Cyrl-ME` with `sr-Latn` also loads `sr-Cyrl` and `sr-Latn-ME`.

`defaultLocale` is what every constructor uses when a call names no locale, or one that isn't bundled. Its data is always bundled, so `defaultLocale: "en-GB"` with `locales: ["en"]` adds `en-GB`.

## Sorting strings

This package does not include `Intl.Collator`, so `localeCompare()` ignores its locale and options during SSR and compares strings in code-unit order: `Zoe`, `apple`, `Äpfel`. Browsers use the locale's order. Calls that pass a locale log one warning per QuickJS engine. Calls without one fall back silently.

If a component sorts with `localeCompare()`, the server and the browser can disagree. The page can keep the server's order after hydration, and a click in a `<For>` list can select the wrong item. Sort in a Go loader and render the list in that order, without sorting it again in the client.

## Changing case

`toLocaleUpperCase()` and `toLocaleLowerCase()` ignore their locale during SSR and act like `toUpperCase()` and `toLowerCase()`. This package doesn't change them, and they log no warning. Turkish, Azerbaijani and Lithuanian have case rules of their own, so there the server's letters can be wrong: `"istanbul".toLocaleUpperCase("tr")` gives `ISTANBUL` where browsers give `İSTANBUL`. The page can keep the server's text after hydration.

For those languages, change case in a Go loader with [`golang.org/x/text/cases`](https://pkg.go.dev/golang.org/x/text/cases), such as `cases.Upper(language.Turkish).String(name)`, and render the result.

## Memory and pool sizing

FormatJS CLDR locale tables live on the QuickJS heap per pooled engine:

| Configuration | Approx. `ssr.js` overhead | Approx. heap per engine |
| --- | --- | --- |
| 1 locale (`en`), `timeZones: false` | ~730 KiB | ~11 MiB |
| 1 locale (`en`), `timeZones: "golden"` | ~950 KiB | ~14 MiB |
| 2 locales (`en`, `de`), `timeZones: "golden"` | ~1.2 MiB | ~19 MiB |

With 2 or more locales, raise `quickjs.Limits.MemoryLimitBytes` and `HeapRecycleWatermarkBytes` (for example `64 << 20` and `48 << 20`) so pooled engines are reused instead of discarded after each render.
