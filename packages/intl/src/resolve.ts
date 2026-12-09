import { createRequire } from "node:module";
import type { GoSolidIntlOptions, IntlExtra } from "./index.js";

const require = createRequire(import.meta.url);

const extraPackage: Readonly<Record<IntlExtra, string>> = {
  ListFormat: "@formatjs/intl-listformat",
  RelativeTimeFormat: "@formatjs/intl-relativetimeformat",
  DisplayNames: "@formatjs/intl-displaynames",
};

function resolveLocaleData(pkg: string, locale: string): string {
  const candidates = [locale];
  const dash = locale.indexOf("-");
  if (dash > 0) candidates.push(locale.slice(0, dash));
  for (const tag of candidates) {
    try {
      return require.resolve(`${pkg}/locale-data/${tag}.js`);
    } catch {
      // Try base language tag next.
    }
  }
  throw new Error(`@lunarhue/gosolid-intl: no CLDR locale data for "${locale}" in ${pkg}`);
}

/** Resolved module paths to bundle into `virtual:gosolid/intl`. */
export interface ResolvedIntlModules {
  /** Side-effect data modules (CLDR locale data and time zone tables) in load order. */
  readonly dataModules: readonly string[];
  /** Default locale to set after loading data. */
  readonly defaultLocale: string;
  /** Default time zone to set (defaults to `"UTC"`). */
  readonly defaultTimeZone: string;
  /** Deduplicated extra constructors requested. */
  readonly extras: readonly IntlExtra[];
}

/**
 * Resolves the exact FormatJS CLDR and timezone data files for `options` from
 * `@lunarhue/gosolid-intl`'s own dependencies, so strict pnpm/bun layouts
 * never require apps to install `@formatjs/*` packages directly.
 */
export function resolveIntlModules(options: GoSolidIntlOptions): ResolvedIntlModules {
  if (options.locales.length === 0) {
    throw new Error("@lunarhue/gosolid-intl: options.locales must list at least one BCP 47 locale (e.g. ['en'])");
  }
  const locales = [...new Set(options.locales)];
  const extras = [...new Set(options.extras ?? [])];
  const dataModules: string[] = [];

  for (const locale of locales) {
    dataModules.push(
      resolveLocaleData("@formatjs/intl-pluralrules", locale),
      resolveLocaleData("@formatjs/intl-numberformat", locale),
      resolveLocaleData("@formatjs/intl-datetimeformat", locale),
    );
    for (const extra of extras) {
      dataModules.push(resolveLocaleData(extraPackage[extra], locale));
    }
  }

  const timeZones = options.timeZones ?? "golden";
  if (timeZones === "golden") {
    dataModules.push(require.resolve("@formatjs/intl-datetimeformat/add-golden-tz.js"));
  } else if (timeZones === "all") {
    dataModules.push(require.resolve("@formatjs/intl-datetimeformat/add-all-tz.js"));
  }

  return {
    dataModules,
    defaultLocale: options.defaultLocale ?? locales[0] ?? "en",
    defaultTimeZone: options.defaultTimeZone ?? "UTC",
    extras,
  };
}
