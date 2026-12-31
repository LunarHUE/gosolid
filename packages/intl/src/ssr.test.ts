// Formats in a realm without `Intl`, as QuickJS does, with the data files
// `resolveIntlModules` picks. The expected strings are Chromium's.
// e2e/specs/intl.spec.ts compares the same cases with the browser itself.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createContext, runInContext, Script } from "node:vm";
import { build } from "vite";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { GoSolidIntlOptions, IntlExtra } from "./index.js";
import { resolveIntlModules } from "./resolve.js";

const src = (file: string): string => fileURLToPath(new URL(file, import.meta.url));

// Loading one locale's date data takes about 0.3 s.
vi.setConfig({ testTimeout: 30_000 });

const allExtras: readonly IntlExtra[] = ["ListFormat", "RelativeTimeFormat", "DisplayNames"];

let polyfill = new Script("");
beforeAll(async () => {
  const entry = "\0entry";
  const output = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [
      {
        name: "entry",
        resolveId: (id) => (id === "entry" ? entry : undefined),
        load: (id) =>
          id === entry
            ? [
                `import { setDefaultLocale, setDefaultTimeZone } from ${JSON.stringify(src("core.ts"))};`,
                ...["list-format.ts", "relative-time-format.ts", "display-names.ts"].map((file) => `import ${JSON.stringify(src(file))};`),
                "Object.assign(globalThis, { setDefaultLocale, setDefaultTimeZone });",
              ].join("\n")
            : undefined,
      },
    ],
    build: { write: false, minify: false, target: "es2023", rolldownOptions: { input: "entry", output: { format: "iife" } } },
  });
  const [result] = Array.isArray(output) ? output : [output];
  const chunk = result !== undefined && "output" in result ? result.output[0] : undefined;
  if (chunk === undefined) throw new Error("the polyfill didn't build");
  polyfill = new Script(chunk.code);
}, 30_000);

/** Evaluates each expression in a bundle configured with `options`. */
function ssr(options: GoSolidIntlOptions, expressions: readonly string[]): unknown[] {
  const resolved = resolveIntlModules({ timeZones: false, ...options });
  const realm = createContext({});
  runInContext("delete globalThis.Intl", realm);
  polyfill.runInContext(realm);
  for (const file of resolved.dataModules) runInContext(readFileSync(file, "utf8"), realm);
  runInContext(`setDefaultLocale(${JSON.stringify(resolved.defaultLocale)})`, realm);
  return expressions.map((expression) => runInContext(expression, realm) as unknown);
}

const day = "new Date(Date.UTC(2024, 2, 5, 12))";
const september = "new Date(Date.UTC(2026, 8, 12, 12))";
const march = "new Date(Date.UTC(2026, 2, 5, 12))";
const region = (code: string): string => `new Intl.DisplayNames(undefined, { type: "region" }).of("${code}")`;
const fullDate = (tag: string): string => `new Intl.DateTimeFormat("${tag}", { dateStyle: "full" }).format(${day})`;
const numericDate = (tag: string): string =>
  `new Intl.DateTimeFormat("${tag}", { year: "numeric", month: "2-digit", day: "2-digit" }).format(${march})`;
const month = (tag: string): string => `new Intl.DateTimeFormat("${tag}", { month: "long" }).format(${september})`;
const compact = (tag: string, value: number, display = "short"): string =>
  `new Intl.NumberFormat("${tag}", { notation: "compact", compactDisplay: "${display}" }).format(${value})`;
const resolvedLocale = (ctor: string, tag: string, options = "undefined"): string =>
  `new Intl.${ctor}(${JSON.stringify(tag)}, ${options}).resolvedOptions().locale`;

describe("script-aware fallback (#214)", () => {
  it("formats zh-TW in Traditional Chinese", () => {
    expect(
      ssr({ locales: ["en", "de", "zh-TW"], defaultLocale: "en", extras: allExtras }, [
        fullDate("en"),
        fullDate("de"),
        fullDate("zh-TW"),
        compact("zh-TW", 123_456),
        `new Intl.PluralRules("zh-TW").select(1)`,
        `new Intl.PluralRules("zh-Hant").select(1)`,
        `new Intl.DisplayNames("zh-TW", { type: "region" }).of("US")`,
        ...["DateTimeFormat", "NumberFormat", "PluralRules", "ListFormat", "RelativeTimeFormat"].map((ctor) => resolvedLocale(ctor, "zh-TW")),
      ]),
    ).toEqual([
      "Tuesday, March 5, 2024",
      "Dienstag, 5. März 2024",
      "2024年3月5日 星期二",
      "12萬",
      "other",
      "other",
      "美國",
      "zh-TW",
      "zh-TW",
      "zh-TW",
      "zh-TW",
      "zh-TW",
    ]);
  });

  it("picks the script of the region for zh-HK, zh-MO, pa-PK and sr-ME", () => {
    expect(
      ssr({ locales: ["en", "zh-HK", "zh-MO", "pa-PK", "sr-ME"] }, [
        compact("zh-HK", 123_456),
        ...["zh-HK", "zh-MO", "pa-PK", "sr-ME"].map((tag) => resolvedLocale("NumberFormat", tag)),
        compact("sr-ME", 2000),
      ]),
    ).toEqual(["123K", "zh-HK", "zh-MO", "pa-PK", "sr-ME", "2\u00a0hilj."]);
  });

  it("keeps Simplified and Traditional Chinese apart in either order", () => {
    for (const locales of [["en", "zh", "zh-TW"], ["en", "zh-TW", "zh"]]) {
      expect(ssr({ locales }, ["zh", "zh-CN", "zh-TW", "zh-Hant"].map((tag) => compact(tag, 123_456)))).toEqual(["12万", "12万", "12萬", "12萬"]);
    }
  });
});

describe("canonicalization (#249)", () => {
  it("loads the regional data for tags in any case and with extensions", () => {
    expect(
      ssr({ locales: ["en", "de", "en-gb", "de-CH-u-nu-latn"], defaultLocale: "en" }, [
        numericDate("en-GB"),
        numericDate("en-gb"),
        `new Intl.NumberFormat("en-GB", { style: "currency", currency: "USD" }).format(1234.5)`,
        `new Intl.NumberFormat("de-CH").format(1234567.89)`,
        `new Intl.NumberFormat("de-CH-u-nu-latn").format(1234567.89)`,
        numericDate("en"),
      ]),
    ).toEqual(["05/03/2026", "05/03/2026", "US$1,234.50", "1'234'567.89", "1'234'567.89", "03/05/2026"]);
  });
});

const thrown = (code: string): string => `(() => { try { ${code}; } catch (error) { return error.name; } })()`;

describe("defaultLocale (#268)", () => {
  const defaults = [
    "new Intl.DateTimeFormat().resolvedOptions().locale",
    "new Intl.NumberFormat().resolvedOptions().locale",
    "new Intl.PluralRules().resolvedOptions().locale",
    "new Intl.ListFormat().resolvedOptions().locale",
    "new Intl.RelativeTimeFormat([]).resolvedOptions().locale",
    `new Intl.DisplayNames(undefined, { type: "region" }).resolvedOptions().locale`,
  ];

  it("applies to every constructor, whatever its place in locales", () => {
    for (const locales of [["en", "de"], ["de", "en"]]) {
      expect(
        ssr({ locales, defaultLocale: "de", extras: allExtras }, [
          ...defaults,
          `new Intl.ListFormat().format(["a", "b"])`,
          `new Intl.RelativeTimeFormat().format(2, "day")`,
          `new Intl.DisplayNames(undefined, { type: "region" }).of("US")`,
        ]),
      ).toEqual(["de", "de", "de", "de", "de", "de", "a und b", "in 2 Tagen", "Vereinigte Staaten"]);
    }
  });

  // [locales, defaultLocale, expected], each pair both ways.
  it.each([
    ["en-GB", "en-US", ["3/5/26", "a, b, and c", "United States"]],
    ["en-US", "en-GB", ["05/03/2026", "a, b and c", "United States"]],
    ["de-CH", "de", ["1.234,5", "Vereinigte Staaten"]],
    ["de", "de-CH", ["1'234.5", "Vereinigte Staaten"]],
    ["zh-HK", "zh-TW", ["2026/3/5", "義大利"]],
    ["zh-TW", "zh-HK", ["5/3/2026", "意大利"]],
  ])("keeps its region beside %s: %s", (locale, defaultLocale, expected) => {
    const calls = {
      en: [`new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(${march})`, `new Intl.ListFormat().format(["a", "b", "c"])`, region("US")],
      de: ["new Intl.NumberFormat().format(1234.5)", region("US")],
      zh: [`new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(${march})`, region("IT")],
    }[defaultLocale.slice(0, 2)];
    expect(ssr({ locales: [locale], defaultLocale, extras: allExtras }, calls ?? [])).toEqual(expected);
  });

  it("formats with root data for und", () => {
    expect(ssr({ locales: ["und"], extras: allExtras }, [`new Intl.NumberFormat("und").format(1234.5)`, ...defaults])).toEqual([
      "1,234.5",
      ...Array.from({ length: 6 }, () => "und"),
    ]);
  });

  it("is what the extras use for a locale that isn't bundled", () => {
    expect(
      ssr({ locales: ["en", "de"], defaultLocale: "de", extras: allExtras }, [
        `new Intl.ListFormat("fr").format(["a", "b"])`,
        `new Intl.ListFormat(["fr", "en-US"]).format(["a", "b"])`,
        `new Intl.RelativeTimeFormat("fr").format(2, "day")`,
        `new Intl.DisplayNames("fr", { type: "region" }).of("US")`,
        `new Intl.ListFormat("en-AU", { localeMatcher: "lookup" }).format(["a", "b"])`,
      ]),
    ).toEqual(["a und b", "a and b", "in 2 Tagen", "Vereinigte Staaten", "a and b"]);
  });

  it("takes any spelling, and falls back when a constructor has no data for the region", () => {
    expect(ssr({ locales: ["en", "de-at"], defaultLocale: "de-at-u-nu-latn", extras: allExtras }, defaults)).toEqual(["de-AT", "de-AT", "de", "de-AT", "de-AT", "de-AT"]);
    expect(ssr({ locales: ["en", "zh"], defaultLocale: "zh-tw", extras: allExtras }, defaults)).toEqual(Array.from({ length: 6 }, () => "zh-TW"));
    expect(ssr({ locales: ["en"], defaultLocale: "en-US", extras: allExtras }, defaults)).toEqual(Array.from({ length: 6 }, () => "en-US"));
  });

  it("keeps the extras' own argument errors, statics and identity", () => {
    expect(
      ssr({ locales: ["en", "de"], defaultLocale: "de", extras: allExtras }, [
        thrown("new Intl.DisplayNames('fr')"),
        thrown("new Intl.ListFormat('fr', null)"),
        thrown("new Intl.ListFormat('fr', { localeMatcher: 'nope' })"),
        thrown("new Intl.ListFormat('not a tag')"),
        thrown("Intl.ListFormat()"),
        "new Intl.ListFormat() instanceof Intl.ListFormat",
        "Intl.ListFormat.name",
        `Intl.ListFormat.supportedLocalesOf(["de-DE", "fr"]).join()`,
      ]),
    ).toEqual(["TypeError", "TypeError", "RangeError", "RangeError", "TypeError", true, "ListFormat", "de-DE"]);
  });
});

describe("two scripts of one language (#278)", () => {
  const tags = ["sr", "sr-RS", "sr-Cyrl-RS", "sr-Cyrl", "sr-Latn", "sr-Latn-RS"];

  it("keeps sr-RS and sr-Cyrl-RS in Cyrillic beside sr-Latn", () => {
    for (const locales of [["sr", "sr-Latn"], ["sr-latn", "sr-RS"]]) {
      const formatted = ssr({ locales }, [...tags.map(month), ...tags.map((tag) => compact(tag, 2_000_000, "long"))]);
      expect(formatted).toEqual([
        "септембар",
        "септембар",
        "септембар",
        "септембар",
        "septembar",
        "septembar",
        "2 милиона",
        "2 милиона",
        "2 милиона",
        "2 милиона",
        "2 miliona",
        "2 miliona",
      ]);
    }
  });

  it("does the same for bs, uz and az", () => {
    const formatted = ssr({ locales: ["en", "bs", "bs-Cyrl", "uz", "uz-Cyrl", "az", "az-Cyrl"] }, ["bs-BA", "uz-UZ", "az-AZ", "bs-Cyrl", "uz-Cyrl", "az-Cyrl"].map(month));
    expect(formatted).toEqual(["septembar", "Sentabr", "sentyabr", "септембар", "сентябр", "Сентјабр"]);
  });
});

const message = (code: string): string => `(() => { try { ${code}; } catch (error) { return error.name + ": " + error.message; } })()`;
const inZone = (zone: string): string => `new Intl.DateTimeFormat("en", { timeZone: "${zone}", timeStyle: "short" })`;
const hours = (tag: string, options: string): string => `new Intl.DateTimeFormat("${tag}", { timeZone: "UTC", ${options} }).format(new Date("2026-03-05T09:00Z"))`;

describe("time zones without data (#395)", () => {
  it("names the zone and suggests timeZones: 'all'", () => {
    const errors = ssr({ locales: ["en"], timeZones: "golden" }, [
      message(inZone("Europe/Kyiv")),
      message(inZone("Europe/Kyiv").replace("new ", "")),
      message(`setDefaultTimeZone("Europe/Kyiv")`),
    ]);
    for (const error of errors) {
      expect(error).toMatch(/^RangeError: Invalid timeZoneName: "Europe\/Kyiv" is not a valid IANA time zone, or its data is not bundled\./);
      expect(error).toContain('timeZones: "all"');
    }
  });

  it("keeps other errors, zones and the constructor's identity", () => {
    expect(
      ssr({ locales: ["en"], timeZones: "golden" }, [
        message(`new Intl.DateTimeFormat("en", { calendar: "!" })`),
        message(`new Intl.DateTimeFormat("en", null)`).replace(' + ": " + error.message', ""),
        `${inZone("America/New_York")}.format(${day})`,
        `${inZone("America/New_York")} instanceof Intl.DateTimeFormat`,
        `${inZone("America/New_York")}.constructor === Intl.DateTimeFormat`,
        `Intl.DateTimeFormat("en", { timeZone: "UTC" }) instanceof Intl.DateTimeFormat`,
        "Intl.DateTimeFormat.name",
      ]),
    ).toEqual(["RangeError: Malformed calendar", "TypeError", "7:00\u202fAM", true, true, true, "DateTimeFormat"]);
  });
});

describe("differences the README lists", () => {
  it("formats a same-day range over a clock change with the start's zone (#398)", () => {
    expect(
      ssr({ locales: ["en"], timeZones: "golden" }, [
        `new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit", timeZone: "Europe/Berlin", timeZoneName: "short" })
          .formatRange(new Date("2026-03-29T00:30Z"), new Date("2026-03-29T02:30Z")).replace(/\\s/g, " ")`,
      ]),
    ).toEqual(["1:30 – 4:30 AM GMT+1"]);
  });

  it("formats French and numeric hours as the README says (#404)", () => {
    expect(
      ssr({ locales: ["fr", "de"] }, [hours("fr", `hour: "numeric"`), hours("de", `hour: "numeric", minute: "2-digit"`)]),
    ).toEqual(["09", "09:00"]);
  });
});
