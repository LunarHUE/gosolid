import ListFormat from "@formatjs/intl-listformat";
import { ensureIntlObject, followDefaultLocale } from "./core.js";

/** Installs `Intl.ListFormat` onto `globalThis.Intl`. */
export function installListFormat(): void {
  ensureIntlObject().ListFormat = followDefaultLocale(ListFormat);
}

installListFormat();
