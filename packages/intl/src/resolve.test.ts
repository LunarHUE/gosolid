import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveIntlModules } from "./resolve.js";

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

  it("rejects empty locales and unknown locale tags", () => {
    expect(() => resolveIntlModules({ locales: [] })).toThrow(/at least one/);
    expect(() => resolveIntlModules({ locales: ["zz-INVALID"] })).toThrow(/no CLDR locale data/);
  });
});
