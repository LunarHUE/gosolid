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
        defaultTimeZone: "UTC", // SSR only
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

FormatJS and the browser can carry different CLDR versions, so a string may still differ in its spaces or punctuation, for example a narrow no-break space before `PM`. Hours can differ in more than that:

- French hours without minutes lose their unit. `{ hour: "numeric" }` gives `09` on the server and `09 h` in Chromium 161, for `fr` and `fr-CA`. FormatJS has CLDR 49, which dropped the `h`, and Chromium 161 has CLDR 48. No option brings it back, so format the hour in a Go loader or render it with `<ClientOnly>` if the two must match.
- `{ hour: "numeric", minute: "2-digit" }` keeps a leading zero in many locales with a 24-hour clock, including `de`, `fr`, `pt-PT` and `en-GB`. The server gives `09:00` and Chromium `9:00`, with or without seconds. This isn't a CLDR difference: FormatJS keeps the width in the locale's pattern, and Chromium uses the one you asked for. For the same digits on both sides, use `"2-digit"` for both fields, `"numeric"` for both, or `timeStyle: "short"`.

The page keeps the server's text after hydration, with no warning.

`Intl.DateTimeFormat.prototype.formatRange()` also differs when the options leave out the day or the month, such as `{ day: "numeric" }` or `{ month: "short", hour: "numeric" }`. Browsers add the missing date fields there and FormatJS doesn't, so ask for the fields you want to see.

A `formatRange()` within one day that crosses a clock change has one time zone name for both ends. The server shows the start's, as ECMA-402 specifies, and Chromium shows the end's. On March 29, 2026 in `Europe/Berlin`, with `timeZoneName: "short"`, the server gives `1:30 – 4:30 AM GMT+1` and Chromium `1:30 – 4:30 AM GMT+2`. With `timeZoneName: "shortOffset"`, Chromium leaves the zone out of any range within one day. If a range can cross a clock change, call `format()` on the start and the end separately.

When you request seconds without an hour, FormatJS can render `00:00` where browsers render `0`. Japanese date ranges with a time zone name can also use a different pattern.

## Locales

`locales` takes any valid BCP 47 tag. `en-gb` loads `en-GB`, and an extension such as `-u-nu-latn` is dropped when picking data. You can still pass it to a constructor. An invalid tag such as `en_US` fails the build.

A region without data of its own uses the data in its script, so `zh-TW` loads Traditional Chinese (`zh-Hant`) and `sr-ME` loads Latin Serbian. List every script you format in. With only `zh` bundled, a request for `zh-TW` gets `defaultLocale`.

When you bundle two scripts of a language, such as `sr` and `sr-Latn`, `sr-RS` stays in Cyrillic whatever the order of `locales`. Some constructors may need additional locale files. For example, `sr-Cyrl-ME` with `sr-Latn` also loads `sr-Cyrl` and `sr-Latn-ME`.

`defaultLocale` is what every constructor uses when a call names no locale, or one that isn't bundled. Its data is always bundled, so `defaultLocale: "en-GB"` with `locales: ["en"]` adds `en-GB`.

## Time zones

`timeZones` picks the time zone data in `ssr.js`:

- `"golden"`, the default, has 247 zones. With their aliases it accepts 326 of the 418 zones Node 24 lists.
- `"all"` has every IANA zone. It added 133 kB to one app's `ssr.js`, or 19 kB gzipped.
- `false` has only UTC and fixed offsets such as `+02:00`.

`"golden"` leaves out some zones with many users: `Europe/Kyiv`, `America/Argentina/Buenos_Aires`, `Asia/Yangon`, `America/Indiana/Indianapolis` and `America/Nuuk`, among others. Formatting in one of them throws a `RangeError` that names the zone. Uncaught during a server render, it fails the page with a 500. Use `"all"` if visitors or data can bring any zone.

`defaultTimeZone` is the zone `Intl.DateTimeFormat` and `toLocaleString()` use during SSR when a call names none. It defaults to `"UTC"`. The build fails if the name is invalid or `timeZones` has no data for it.

It has no effect in the browser, which uses the visitor's zone, or on `Date` methods such as `getHours()`, which stay in the server's zone. With `defaultTimeZone: "Asia/Tokyo"`, noon UTC renders as `9:00:00 PM` on the server and formats as `7:00:00 AM` in a browser in New York. To show the same time on both sides, pass `timeZone` in each call.

## Sorting strings

This package does not include `Intl.Collator`. Without one, `localeCompare()` ignores its locale and options during SSR and compares strings in code-unit order: `Zoe`, `apple`, `Äpfel`. Browsers use the locale's order. Calls that pass a locale log one warning per QuickJS engine. Calls without one fall back silently.

If a component sorts with `localeCompare()`, the server and the browser can then disagree. The page can keep the server's order after hydration, and a click in a `<For>` list can select the wrong item.

To sort in the locale's order during SSR, turn on the collator in the Go module. It works with or without this package, and its tables stay out of `ssr.js` and the QuickJS heap:

```go
import (
	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/engine/quickjs/collator"
	"github.com/lunarhue/gosolid/go/gosolid"
)

gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}, quickjs.WithCollator(collator.New())))
```

With the stock worker, pass `gosolid-ssr -collator`.

`Intl.Collator` and `localeCompare()` then take the standard locales and options. Importing the package adds about 1.6 MB to a stripped Go binary. Apps that don't import it don't link the tables.

The order can still differ from the browser's in a few cases:

- The tables are from CLDR 23, so a locale whose rules changed since then, such as Latvian, sorts some letters differently.
- Latin sorts before other scripts in every locale. Browsers put Cyrillic first for `ru`, for example.
- `usage: "search"` compares like `"sort"`. The `collation` values are `phonebk` for `de`, `phonetic` for `ln`, and `pinyin` and `stroke` for `zh`. Others are ignored.
- A call that names no locale, or one the collator doesn't support, uses `en`. The collator doesn't read `defaultLocale`, so pass the locale in each call.

For an order that is the same on both sides whatever the locale, sort in a Go loader and render the list in that order, without sorting it again in the client.

Without this package, the collator is the only thing on `Intl`. Code that checks for `Intl` and then uses `Intl.NumberFormat` fails there.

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

The stock `gosolid-ssr` worker takes the same limits as flags:

```sh
gosolid-ssr -bundle dist/ssr.js -socket /run/myapp/ssr.sock -memory-limit 64MiB -heap-watermark 48MiB
```

Set both. With only `-memory-limit`, the worker still discards engines after each render. With only `-heap-watermark`, an app that runs out of memory still answers 500.

One locale can need this too. A page that used `DateTimeFormat`, `NumberFormat` and `PluralRules` in `en` held about 21 MiB after a render, over the 16 MiB default watermark, so every request paid for a new engine.
