export { installCore, setDefaultLocale, setDefaultTimeZone } from "./core.js";
export { installDisplayNames } from "./display-names.js";
export { installListFormat } from "./list-format.js";
export { installRelativeTimeFormat } from "./relative-time-format.js";

/** Optional ECMA-402 constructors beyond the default core set. */
export type IntlExtra = "ListFormat" | "RelativeTimeFormat" | "DisplayNames";

/** Time zone dataset bundled for `Intl.DateTimeFormat`. */
export type IntlTimeZones = "golden" | "all" | false;

/** Configuration for GoSolid's opt-in `Intl` polyfill in QuickJS SSR. */
export interface GoSolidIntlOptions {
  /** BCP 47 locales whose CLDR data is bundled into `ssr.js`, e.g. `["en", "de"]`. */
  readonly locales: readonly string[];
  /** Default locale when callers omit one. Defaults to `locales[0]`. */
  readonly defaultLocale?: string;
  /**
   * Time zone data for SSR. `"golden"` (default) has 247 zones and leaves out
   * some real ones, such as `Europe/Kyiv` and `America/Argentina/Buenos_Aires`,
   * which throw a `RangeError`. `"all"` has every IANA zone. `false` has UTC
   * and fixed offsets only.
   */
  readonly timeZones?: IntlTimeZones;
  /**
   * Default IANA time zone for `Intl.DateTimeFormat` and `toLocaleString()`
   * during SSR only. Browsers keep the visitor's own zone, and `Date` methods
   * such as `getHours()` don't change. `timeZones` must have its data, or the
   * build fails. Defaults to `"UTC"`.
   */
  readonly defaultTimeZone?: string;
  /** Optional extra `Intl` constructors to include. */
  readonly extras?: readonly IntlExtra[];
}
