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

## Locales

`locales` takes any valid BCP 47 tag. `en-gb` loads `en-GB`, and an extension such as `-u-nu-latn` is dropped when picking data. You can still pass it to a constructor. An invalid tag such as `en_US` fails the build.

A region without data of its own uses the data in its script, so `zh-TW` loads Traditional Chinese (`zh-Hant`) and `sr-ME` loads Latin Serbian. List every script you format in. With only `zh` bundled, a request for `zh-TW` gets `defaultLocale`.

When you bundle two scripts of a language, such as `sr` and `sr-Latn`, `sr-RS` stays in Cyrillic whatever the order of `locales`. Some constructors may need additional locale files. For example, `sr-Cyrl-ME` with `sr-Latn` also loads `sr-Cyrl` and `sr-Latn-ME`.

`defaultLocale` is what every constructor uses when a call names no locale, or one that isn't bundled. Its data is always bundled, so `defaultLocale: "en-GB"` with `locales: ["en"]` adds `en-GB`.

## Sorting strings

This package does not include `Intl.Collator`, so `localeCompare()` ignores its locale and options during SSR and compares strings in code-unit order: `Zoe`, `apple`, `Äpfel`. Browsers use the locale's order. Calls that pass a locale log one warning per QuickJS engine. Calls without one fall back silently.

If a component sorts with `localeCompare()`, the server and the browser can disagree. The page can keep the server's order after hydration, and a click in a `<For>` list can select the wrong item. Sort in a Go loader and render the list in that order, without sorting it again in the client.

## Memory and pool sizing

FormatJS CLDR locale tables live on the QuickJS heap per pooled engine:

| Configuration | Approx. `ssr.js` overhead | Approx. heap per engine |
| --- | --- | --- |
| 1 locale (`en`), `timeZones: false` | ~730 KiB | ~11 MiB |
| 1 locale (`en`), `timeZones: "golden"` | ~950 KiB | ~14 MiB |
| 2 locales (`en`, `de`), `timeZones: "golden"` | ~1.2 MiB | ~19 MiB |

With 2 or more locales, raise `quickjs.Limits.MemoryLimitBytes` and `HeapRecycleWatermarkBytes` (for example `64 << 20` and `48 << 20`) so pooled engines are reused instead of discarded after each render.
