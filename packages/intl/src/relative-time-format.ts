import RelativeTimeFormat from "@formatjs/intl-relativetimeformat";
import { ensureIntlObject, followDefaultLocale } from "./core.js";

/** Installs `Intl.RelativeTimeFormat` onto `globalThis.Intl`. */
export function installRelativeTimeFormat(): void {
  ensureIntlObject().RelativeTimeFormat = followDefaultLocale(RelativeTimeFormat);
}

installRelativeTimeFormat();
