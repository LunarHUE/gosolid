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
  /** Time zone dataset: `"golden"` (default, ~45 common zones), `"all"` (full IANA), or `false` (UTC offsets only). */
  readonly timeZones?: IntlTimeZones;
  /** Default IANA time zone for `Intl.DateTimeFormat`. Defaults to `"UTC"`. */
  readonly defaultTimeZone?: string;
  /** Optional extra `Intl` constructors to include. */
  readonly extras?: readonly IntlExtra[];
}
