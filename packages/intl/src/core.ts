import { DateTimeFormat } from "@formatjs/intl-datetimeformat";
import { getCanonicalLocales } from "@formatjs/intl-getcanonicallocales";
import { Locale } from "@formatjs/intl-locale";
import { NumberFormat } from "@formatjs/intl-numberformat";
import { PluralRules } from "@formatjs/intl-pluralrules";
import { installRangeYears } from "./date-time-range.js";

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
  intl.DateTimeFormat = DateTimeFormat;
  installRangeYears();
  setDefaultTimeZone("UTC");
}

/** Sets the default locale on every installed FormatJS Intl constructor. */
export function setDefaultLocale(locale: string): void {
  const intl = ensureIntlObject();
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
      Reflect.set(ctor, "__defaultLocale", locale);
    }
  }
}

/** Sets the default IANA time zone for `Intl.DateTimeFormat` (defaults to `"UTC"`). */
export function setDefaultTimeZone(timeZone: string): void {
  const intl = ensureIntlObject();
  const dtf = intl.DateTimeFormat;
  if (typeof dtf === "function") {
    const fn: unknown = Reflect.get(dtf, "__setDefaultTimeZone");
    if (typeof fn === "function") Reflect.apply(fn, dtf, [timeZone]);
  }
}

// Install immediately when imported as an ESM side-effect module so subsequent
// static `import ".../locale-data/*.js"` statements see `globalThis.Intl`.
installCore();
