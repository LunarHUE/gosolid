import { DateTimeFormat as DateTimeFormatImpl } from "@formatjs/intl-datetimeformat";

type DateTimeFormat = InstanceType<typeof DateTimeFormatImpl>;
type Endpoint = Parameters<DateTimeFormat["formatRange"]>[0];

const prototype = DateTimeFormatImpl.prototype;
// Read once, at load, so installing twice never wraps the wrapper.
const formatRange: DateTimeFormat["formatRange"] = Reflect.get(prototype, "formatRange");
const formatRangeToParts: DateTimeFormat["formatRangeToParts"] = Reflect.get(prototype, "formatRangeToParts");

// The same format with a year, or null when the format never gains one.
const withYear = new WeakMap<DateTimeFormat, DateTimeFormat | null>();

// resolvedOptions() types its fields as plain strings, which the constructor's options don't take.
const widen = (locale: string, options: object): DateTimeFormat => Reflect.construct(DateTimeFormatImpl, [locale, options]);

function yearFormat(format: DateTimeFormat): DateTimeFormat | null {
  let wider = withYear.get(format);
  if (wider === undefined) {
    const { locale, hour12: _, ...options } = format.resolvedOptions();
    // Browsers leave the year out next to an era or seconds, and next to a time
    // zone name unless the format has an hour.
    const gainsYear =
      options.month !== undefined &&
      options.day !== undefined &&
      options.year === undefined &&
      options.era === undefined &&
      options.second === undefined &&
      options.fractionalSecondDigits === undefined &&
      (options.timeZoneName === undefined || options.hour !== undefined);
    wider = gainsYear ? widen(locale, { ...options, year: "numeric" }) : null;
    withYear.set(format, wider);
  }
  return wider;
}

/** The year `date` falls in, in the format's calendar and time zone. */
function yearOf(format: DateTimeFormat, date: Endpoint): string {
  return format
    .formatToParts(date)
    .filter(({ type }) => type === "year" || type === "relatedYear" || type === "yearName" || type === "era")
    .map(({ value }) => value)
    .join(" ");
}

const isInstant = (value: unknown): value is number | Date => typeof value === "number" || value instanceof Date;

/** The format to use for a range: `format`, or one with a year if the range needs it. */
function rangeFormat(format: DateTimeFormat, start: Endpoint, end: Endpoint): DateTimeFormat {
  // Leave Temporal values, and the errors for bad arguments, to FormatJS.
  if (!isInstant(start) || !isInstant(end) || Number.isNaN(Number(start)) || Number.isNaN(Number(end))) return format;
  const wider = yearFormat(format);
  return wider !== null && yearOf(wider, start) !== yearOf(wider, end) ? wider : format;
}

const patched = {
  formatRange(this: DateTimeFormat, start: Endpoint, end: Endpoint) {
    return formatRange.call(rangeFormat(this, start, end), start, end);
  },
  formatRangeToParts(this: DateTimeFormat, start: Endpoint, end: Endpoint) {
    return formatRangeToParts.call(rangeFormat(this, start, end), start, end);
  },
};

/**
 * Makes ranges of a month and day show their years when they cross a year
 * boundary, as browsers do. FormatJS notices that the years differ but falls
 * back to the requested pattern, so "Jul 1, 2026 – Feb 3, 2027" loses both.
 */
export function installRangeYears(): void {
  for (const [name, value] of Object.entries(patched)) {
    Object.defineProperty(prototype, name, { value, writable: true, enumerable: false, configurable: true });
  }
}
