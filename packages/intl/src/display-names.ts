import { DisplayNames } from "@formatjs/intl-displaynames";
import { ensureIntlObject, followDefaultLocale } from "./core.js";

/** Installs `Intl.DisplayNames` onto `globalThis.Intl`. */
export function installDisplayNames(): void {
  ensureIntlObject().DisplayNames = followDefaultLocale(DisplayNames);
}

installDisplayNames();
