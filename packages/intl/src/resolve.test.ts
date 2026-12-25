import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveIntlModules } from "./resolve.js";

// The locale data tags `locales` load from `pkg`, in order.
const loaded = (locales: readonly string[], pkg = "intl-numberformat"): string[] =>
  resolveIntlModules({ locales, timeZones: false, extras: ["ListFormat"] }).dataModules.flatMap((file) => {
    const [, found, tag] = /@formatjs[\\/](intl-\w+)[\\/]locale-data[\\/]([\w-]+)\.js$/.exec(file) ?? [];
    return found === pkg && tag !== undefined ? [tag] : [];
  });

const countWithDefault = (defaultLocale: string): number => resolveIntlModules({ locales: ["en"], defaultLocale, timeZones: false }).dataModules.length;

describe("resolveIntlModules", () => {
  it("resolves core locale data and golden timezones by default", () => {
    const resolved = resolveIntlModules({ locales: ["en", "de"] });
    expect(resolved.defaultLocale).toBe("en");
    expect(resolved.defaultTimeZone).toBe("UTC");
    expect(resolved.extras).toEqual([]);
    // 3 core packages * 2 locales + 1 golden tz file.
    expect(resolved.dataModules).toHaveLength(7);
    for (const file of resolved.dataModules) {
      expect(existsSync(file)).toBe(true);
    }
  });

  it("falls back from region tags to base language tags when needed", () => {
    const resolved = resolveIntlModules({ locales: ["en-US"], timeZones: false });
    expect(resolved.dataModules).toHaveLength(3);
    for (const file of resolved.dataModules) {
      expect(existsSync(file)).toBe(true);
    }
  });

  it("includes requested extras and supports timeZones: 'all'", () => {
    const resolved = resolveIntlModules({
      locales: ["en"],
      defaultLocale: "en",
      defaultTimeZone: "America/New_York",
      timeZones: "all",
      extras: ["ListFormat", "RelativeTimeFormat", "DisplayNames"],
    });
    expect(resolved.defaultTimeZone).toBe("America/New_York");
    expect(resolved.extras).toEqual(["ListFormat", "RelativeTimeFormat", "DisplayNames"]);
    // 6 packages * 1 locale + 1 all-tz file.
    expect(resolved.dataModules).toHaveLength(7);
    for (const file of resolved.dataModules) {
      expect(existsSync(file)).toBe(true);
    }
  });

  it("canonicalizes configured locales and drops their extensions", () => {
    expect(loaded(["en-gb", "de-CH-u-nu-latn", "pt-pt", "zh-hant", "EN"])).toEqual(["en-GB", "de-CH", "pt-PT", "en", "zh-Hant"]);
    expect(resolveIntlModules({ locales: ["en-gb", "en-GB"], timeZones: false }).dataModules).toHaveLength(3);
    expect(resolveIntlModules({ locales: ["en-gb"] }).defaultLocale).toBe("en-GB");
    expect(resolveIntlModules({ locales: ["de"], defaultLocale: "de-ch-u-nu-latn" }).defaultLocale).toBe("de-CH");
  });

  it("falls back to the data in the locale's script", () => {
    for (const [locale, tag] of [
      ["zh-TW", "zh-Hant"],
      ["zh-HK", "zh-Hant-HK"],
      ["zh-CN", "zh"],
      ["pa-PK", "pa-Arab"],
      ["sr-ME", "sr-Latn-ME"],
      ["sr-RS", "sr"],
      ["de-Latn-AT", "de-AT"],
      ["pt-BR", "pt"],
    ] as const) {
      expect(loaded([locale])).toEqual([tag]);
    }
    expect(loaded(["zh-TW"], "intl-pluralrules")).toEqual(["zh"]);
  });

  it("loads a language's own script first, and only once", () => {
    for (const locales of [
      ["sr", "sr-Latn"],
      ["sr-Latn", "sr"],
    ]) {
      expect(loaded(locales)).toEqual(["sr-Cyrl", "sr-Latn"]);
      expect(loaded(locales, "intl-listformat")).toEqual(["sr-Cyrl", "sr-Latn"]);
      expect(loaded(locales, "intl-pluralrules")).toEqual(["sr"]);
    }
    expect(loaded(["sr-Cyrl-ME", "sr-Latn"])).toEqual(["sr-Cyrl", "sr-Latn-ME", "sr-Cyrl-ME", "sr-Latn"]);
    expect(loaded(["zh-Hans-HK", "zh-Hant", "zh"])).toEqual(["zh", "zh-Hant", "zh-Hant-HK", "zh-Hans-HK"]);
  });

  it("adds no data when one script of a language is bundled, or none collide", () => {
    expect(loaded(["en", "sr"])).toEqual(["en", "sr"]);
    expect(loaded(["en", "sr-Latn"])).toEqual(["en", "sr-Latn"]);
    expect(loaded(["zh-TW", "zh"])).toEqual(["zh", "zh-Hant"]);
  });

  it("bundles the default locale when no configured locale covers it", () => {
    expect(countWithDefault("en-US")).toBe(3);
    expect(countWithDefault("de")).toBe(6);
  });

  it("rejects empty locales and unknown locale tags", () => {
    expect(() => resolveIntlModules({ locales: [] })).toThrow(/at least one/);
    expect(() => resolveIntlModules({ locales: ["zz-INVALID"] })).toThrow(/no CLDR locale data/);
    expect(() => resolveIntlModules({ locales: ["en_US"] })).toThrow(/"en_US" is not a valid BCP 47 locale/);
  });
});
