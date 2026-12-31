/**
 * The error to throw for `error`, which formatting with `options` threw.
 * FormatJS says "Invalid timeZoneName" without the zone, both for a typo and
 * for a real zone whose data isn't bundled. Any other error is returned as is.
 */
export function nameTimeZone(error: unknown, options: unknown): unknown {
  if (!(error instanceof RangeError) || error.message !== "Invalid timeZoneName") return error;
  if (typeof options !== "object" || options === null) return error;
  const timeZone = String(Reflect.get(options, "timeZone"));
  return new RangeError(
    `Invalid timeZoneName: ${JSON.stringify(timeZone)} is not a valid IANA time zone, or its data is not bundled. ` +
      'gosolid({ intl: { timeZones: "all" } }) bundles every zone; the default, "golden", leaves some out.',
    { cause: error },
  );
}
