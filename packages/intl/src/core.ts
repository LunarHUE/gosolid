import { DateTimeFormat } from "@formatjs/intl-datetimeformat";
import { getCanonicalLocales } from "@formatjs/intl-getcanonicallocales";
import { Locale } from "@formatjs/intl-locale";
import { NumberFormat } from "@formatjs/intl-numberformat";
import { PluralRules } from "@formatjs/intl-pluralrules";
import { installRangeYears } from "./date-time-range.js";
import { baseLocale, localeCandidates } from "./locale-tags.js";
import { nameTimeZone } from "./time-zone-error.js";

interface MutableIntl {
  getCanonicalLocales?: unknown;
  Locale?: unknown;
  PluralRules?: unknown;
  NumberFormat?: unknown;
  DateTimeFormat?: unknown;
  ListFormat?: unknown;
  RelativeTimeFormat?: unknown;
  DisplayNames?: unknown;
  [Symbol.toStringTag]?: string;
}

/** Returns globalThis.Intl, creating it if the engine has none. */
export function ensureIntlObject(): MutableIntl {
  const host = globalThis as { Intl?: MutableIntl };
  if (host.Intl === undefined) {
    const intl: MutableIntl = {};
    Object.defineProperty(intl, Symbol.toStringTag, {
      value: "Intl",
      writable: false,
      enumerable: false,
      configurable: true,
    });
    host.Intl = intl;
  }
  return host.Intl;
}

// `Intl.DateTimeFormat`, with the time zone in the error for one it can't format.
const NamedDateTimeFormat = new Proxy(DateTimeFormat, {
  apply(target, receiver, args: unknown[]): unknown {
    try {
      return Reflect.apply(target, receiver, args);
    } catch (error) {
      throw nameTimeZone(error, args[1]);
    }
  },
  construct(target, args: unknown[], newTarget): object {
    try {
      return Reflect.construct(target, args, newTarget);
    } catch (error) {
      throw nameTimeZone(error, args[1]);
    }
  },
});

/**
 * Installs the core ECMA-402 constructors onto `globalThis.Intl` without
 * patching frozen built-in prototypes (GoSolid's QuickJS prelude installs
 * `toLocale*String` and `localeCompare` delegates before lockdown).
 */
export function installCore(): void {
  const intl = ensureIntlObject();
  intl.getCanonicalLocales = getCanonicalLocales;
  intl.Locale = Locale;
  intl.PluralRules = PluralRules;
  intl.NumberFormat = NumberFormat;
  intl.DateTimeFormat = NamedDateTimeFormat;
  Object.defineProperty(DateTimeFormat.prototype, "constructor", { value: NamedDateTimeFormat, writable: true, enumerable: false, configurable: true });
  installRangeYears();
  setDefaultTimeZone("UTC");
}

/**
 * Sets the default locale on every installed FormatJS Intl constructor, or
 * the closest one it has data for. Call it once the locale data is loaded.
 */
export function setDefaultLocale(locale: string): void {
  addPluralRuleScripts();
  const intl = ensureIntlObject();
  const candidates = localeCandidates(baseLocale(locale));
  const ctors: readonly unknown[] = [
    intl.PluralRules,
    intl.NumberFormat,
    intl.DateTimeFormat,
    intl.ListFormat,
    intl.RelativeTimeFormat,
    intl.DisplayNames,
  ];
  for (const ctor of ctors) {
    if (typeof ctor === "function") {
      const closest = candidates.find((tag) => hasLocaleData(ctor, tag));
      Reflect.set(ctor, "__defaultLocale", closest ?? baseLocale(locale));
    }
  }
}

function hasLocaleData(ctor: object, tag: string): boolean {
  const data: unknown = Reflect.get(ctor, "localeData");
  return typeof data === "object" && data !== null && Object.hasOwn(data, tag);
}

/**
 * Plural rules come per language, with no file for `zh-Hant`, and FormatJS
 * doesn't match `zh-TW` to `zh`. Registers a language's rules for each script
 * the number data has.
 */
function addPluralRuleScripts(): void {
  for (const tag of Object.keys(NumberFormat.localeData)) {
    const [language = "", script] = tag.split("-");
    if (script?.length !== 4 || hasLocaleData(PluralRules, tag)) continue;
    const data = PluralRules.localeData[language];
    // oxlint-disable-next-line no-underscore-dangle -- FormatJS's name for it.
    if (data !== undefined) PluralRules.__addLocaleData({ data, locale: tag });
  }
}

/**
 * Makes `ctor` follow `setDefaultLocale`. FormatJS's ListFormat,
 * RelativeTimeFormat and DisplayNames have no default locale to set: they
 * fall back to whichever locale data loaded first. NumberFormat has data for
 * the same locales, so it picks the locale when the request has no exact match.
 */
export function followDefaultLocale<T extends new (...args: never[]) => object>(ctor: T): T {
  return new Proxy(ctor, {
    construct(target, args: unknown[], newTarget): object {
      const [locales, options] = args;
      const defaultLocale: unknown = Reflect.get(target, "__defaultLocale");
      const exact = typeof locales === "string" && hasLocaleData(target, locales);
      if (typeof defaultLocale === "string" && !exact && hasLocaleData(NumberFormat, defaultLocale)) {
        const localeMatcher: unknown = typeof options === "object" && options !== null ? Reflect.get(options, "localeMatcher") : undefined;
        const resolved: Intl.NumberFormat = Reflect.construct(NumberFormat, [locales, { localeMatcher }]);
        return Reflect.construct(target, [resolved.resolvedOptions().locale, ...args.slice(1)], newTarget);
      }
      return Reflect.construct(target, args, newTarget);
    },
  });
}

/** Sets the default IANA time zone for `Intl.DateTimeFormat` (defaults to `"UTC"`). */
export function setDefaultTimeZone(timeZone: string): void {
  const intl = ensureIntlObject();
  const dtf = intl.DateTimeFormat;
  if (typeof dtf === "function") {
    const fn: unknown = Reflect.get(dtf, "__setDefaultTimeZone");
    if (typeof fn !== "function") return;
    try {
      Reflect.apply(fn, dtf, [timeZone]);
    } catch (error) {
      throw nameTimeZone(error, { timeZone });
    }
  }
}

// Install immediately when imported as an ESM side-effect module so subsequent
// static `import ".../locale-data/*.js"` statements see `globalThis.Intl`.
installCore();
