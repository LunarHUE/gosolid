import { describe, expect, it } from "vitest";
import { installCore } from "./core.js";

// The locale data registers with the Intl that core installs, so core goes first.
await Promise.all([
  import("@formatjs/intl-datetimeformat/locale-data/de.js"),
  import("@formatjs/intl-datetimeformat/locale-data/en.js"),
  import("@formatjs/intl-datetimeformat/locale-data/ja.js"),
  import("@formatjs/intl-datetimeformat/locale-data/pl.js"),
  import("@formatjs/intl-datetimeformat/add-golden-tz.js"),
  import("@formatjs/intl-numberformat/locale-data/de.js"),
  import("@formatjs/intl-numberformat/locale-data/en.js"),
  import("@formatjs/intl-numberformat/locale-data/ja.js"),
  import("@formatjs/intl-numberformat/locale-data/pl.js"),
]);

const monthDay: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", timeZone: "UTC" };
const july = new Date(Date.UTC(2026, 6, 1));
const february = new Date(Date.UTC(2027, 1, 3));
const september = new Date(Date.UTC(2026, 8, 3));

// Browsers and FormatJS use different spaces around the dash.
const plain = (text: string): string => text.replace(/[\u2009\u202f\u00a0]/g, " ");

function range(locale: string, options: Intl.DateTimeFormatOptions, start: Date | number, end: Date | number): string {
  const format = new Intl.DateTimeFormat(locale, options);
  const text = format.formatRange(start, end);
  expect(format.formatRangeToParts(start, end).map((part) => part.value).join("")).toBe(text);
  return plain(text);
}

describe("ranges across a year boundary", () => {
  // Chromium's output.
  it.each([
    ["en", "Jul 1, 2026 – Feb 3, 2027"],
    ["de", "1. Juli 2026 – 3. Feb. 2027"],
    ["ja", "2026/07/01～2027/02/03"],
    ["pl", "1 lip 2026–3 lut 2027"],
  ])("shows both years in %s", (locale, want) => {
    expect(range(locale, monthDay, july, february)).toBe(want);
    expect(range(locale, monthDay, july.getTime(), february.getTime())).toBe(want);
  });

  it("shows the years of the same day a year apart", () => {
    expect(range("en", monthDay, july, new Date(Date.UTC(2027, 6, 1)))).toBe("Jul 1, 2026 – Jul 1, 2027");
  });

  it("keeps the other fields", () => {
    expect(range("en", { ...monthDay, weekday: "short" }, july, february)).toBe("Wed, Jul 1, 2026 – Wed, Feb 3, 2027");
    expect(range("en", { ...monthDay, hour: "numeric", hour12: false }, july, february)).toMatch(/^Jul 1, 2026, \d\d – Feb 3, 2027, \d\d$/);
  });

  it("compares years in the format's time zone", () => {
    const start = Date.UTC(2026, 11, 31, 12);
    const end = Date.UTC(2027, 0, 1, 2);
    expect(range("en", monthDay, start, end)).toBe("Dec 31, 2026 – Jan 1, 2027");
    expect(range("en", { ...monthDay, timeZone: "America/New_York" }, start, end)).toBe("Dec 31");
  });

  it("returns year parts for each end", () => {
    const parts = new Intl.DateTimeFormat("en", monthDay).formatRangeToParts(july, february);
    expect(parts.filter((part) => part.type === "year")).toEqual([
      { type: "year", value: "2026", source: "startRange" },
      { type: "year", value: "2027", source: "endRange" },
    ]);
  });
});

describe("other ranges", () => {
  it("leaves the year out where browsers do", () => {
    expect(range("en", monthDay, july, september)).toBe("Jul 1 – Sep 3");
    expect(range("en", { month: "long", timeZone: "UTC" }, july, february)).toBe("July – February");
    expect(range("en", { ...monthDay, timeZoneName: "short" }, july, february)).toBe("Jul 1, UTC – Feb 3, UTC");
  });

  it("keeps a requested year and date styles", () => {
    expect(range("en", { ...monthDay, year: "numeric" }, july, february)).toBe("Jul 1, 2026 – Feb 3, 2027");
    expect(range("en", { dateStyle: "medium", timeZone: "UTC" }, july, february)).toBe("Jul 1, 2026 – Feb 3, 2027");
  });

  it("throws as before for bad arguments", () => {
    const format = new Intl.DateTimeFormat("en", monthDay);
    expect(() => format.formatRange(new Date(NaN), july)).toThrow(RangeError);
    // @ts-expect-error a missing end is a type error too
    expect(() => format.formatRange(july)).toThrow(TypeError);
    const other = Object.assign(Object.create(null), { formatRange: Reflect.get(format, "formatRange") });
    expect(() => other.formatRange(july, february)).toThrow(TypeError);
  });

  it("installs once", () => {
    const installed: unknown = Reflect.get(Intl.DateTimeFormat.prototype, "formatRange");
    installCore();
    expect(Reflect.get(Intl.DateTimeFormat.prototype, "formatRange")).toBe(installed);
    expect(Object.keys(Intl.DateTimeFormat.prototype)).toEqual([]);
  });
});
