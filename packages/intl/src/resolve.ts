import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { GoSolidIntlOptions, IntlExtra } from "./index.js";
import { baseLocale, likelyScript, localeCandidates, orderLocaleData } from "./locale-tags.js";

const require = createRequire(import.meta.url);

const extraPackage: Readonly<Record<IntlExtra, string>> = {
  ListFormat: "@formatjs/intl-listformat",
  RelativeTimeFormat: "@formatjs/intl-relativetimeformat",
  DisplayNames: "@formatjs/intl-displaynames",
};

function localeDataFile(pkg: string, tag: string): string | undefined {
  try {
    return require.resolve(`${pkg}/locale-data/${tag}.js`);
  } catch {
    return undefined;
  }
}

function canonicalLocale(locale: string): string {
  try {
    return baseLocale(locale);
  } catch {
    throw new Error(`@lunarhue/gosolid-intl: "${locale}" is not a valid BCP 47 locale`);
  }
}

// A locale's language and script, such as "zh-Hant" for "zh-TW".
const written = (locale: string): string => `${new Intl.Locale(locale).language}-${likelyScript(locale)}`;

// The file's data without the tag it registers, to tell whether two files differ.
const localeDataBody = (file: string, tag: string): string => readFileSync(file, "utf8").replace(new RegExp(`(\\\\?"locale\\\\?":\\s*)\\\\?"${tag}\\\\?"`), "$1");

/** `pkg`'s CLDR files for `locales`, in the order they have to load. */
function resolveLocaleData(pkg: string, locales: readonly string[]): string[] {
  const file = (tag: string): string | undefined => localeDataFile(pkg, tag);
  const tags = locales.map((locale) => {
    const tag = localeCandidates(locale).find((candidate) => file(candidate) !== undefined);
    if (tag === undefined) throw new Error(`@lunarhue/gosolid-intl: no CLDR locale data for "${locale}" in ${pkg}`);
    return tag;
  });
  const ordered = orderLocaleData(tags, (tag) => file(tag) !== undefined);
  return ordered.flatMap((tag) => {
    const path = file(tag);
    if (path === undefined) return [];
    // `sr-Cyrl` registers `sr` as well, so skip `sr.js` when its data is the same.
    const scripted = `${tag}-${likelyScript(tag)}`;
    const other = ordered.includes(scripted) ? file(scripted) : undefined;
    return other !== undefined && localeDataBody(path, tag) === localeDataBody(other, scripted) ? [] : [path];
  });
}

/** Resolved module paths to bundle into `virtual:gosolid/intl`. */
export interface ResolvedIntlModules {
  /** Side-effect data modules (CLDR locale data and time zone tables) in load order. */
  readonly dataModules: readonly string[];
  /** Default locale to set after loading data, canonical and without extensions. */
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
  const locales = [...new Set(options.locales.map(canonicalLocale))];
  const defaultLocale = options.defaultLocale === undefined ? (locales[0] ?? "en") : canonicalLocale(options.defaultLocale);
  // Constructors throw when the default locale has no data at all.
  if (!locales.some((locale) => written(locale) === written(defaultLocale))) locales.push(defaultLocale);
  const extras = [...new Set(options.extras ?? [])];
  const packages = [
    "@formatjs/intl-pluralrules",
    "@formatjs/intl-numberformat",
    "@formatjs/intl-datetimeformat",
    ...extras.map((extra) => extraPackage[extra]),
  ];
  const dataModules = packages.flatMap((pkg) => resolveLocaleData(pkg, locales));

  const timeZones = options.timeZones ?? "golden";
  if (timeZones === "golden") {
    dataModules.push(require.resolve("@formatjs/intl-datetimeformat/add-golden-tz.js"));
  } else if (timeZones === "all") {
    dataModules.push(require.resolve("@formatjs/intl-datetimeformat/add-all-tz.js"));
  }

  return {
    dataModules,
    defaultLocale,
    defaultTimeZone: options.defaultTimeZone ?? "UTC",
    extras,
  };
}
