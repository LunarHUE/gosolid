// FormatJS names its data and default zone with leading underscores.
// oxlint-disable no-underscore-dangle
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { DateTimeFormat } from "@formatjs/intl-datetimeformat";

type TimeZoneData = Parameters<typeof DateTimeFormat.__addTZData>[0];

// The fixed-offset zones FormatJS adds to any data are all that is left.
const noData: TimeZoneData = { abbrvs: "", offsets: "", zones: [] };

/** The data in one of FormatJS's `add-*-tz.js` files, which hand it to `Intl.DateTimeFormat`. */
function readTimeZones(file: string): TimeZoneData {
  let data = noData;
  const add = (added: TimeZoneData): void => {
    data = added;
  };
  runInNewContext(readFileSync(file, "utf8"), { Intl: { DateTimeFormat: { __addTZData: add } } });
  return data;
}

/**
 * Whether FormatJS takes `timeZone` with the data in `file`, or with none.
 * FormatJS decides, so links, letter case and offsets such as `+02:00` count
 * as they do in `ssr.js`. Its own data and default are put back afterwards,
 * since the build may use the same copy.
 */
export function hasTimeZone(timeZone: string, file: string | undefined): boolean {
  if (timeZone === "UTC") return true;
  const { tzData, __defaultTimeZone: defaultTimeZone } = DateTimeFormat;
  try {
    DateTimeFormat.__addTZData(file === undefined ? noData : readTimeZones(file));
    DateTimeFormat.__setDefaultTimeZone(timeZone);
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  } finally {
    DateTimeFormat.tzData = tzData;
    DateTimeFormat.__defaultTimeZone = defaultTimeZone;
  }
}
