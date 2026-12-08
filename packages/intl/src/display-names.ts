import { DisplayNames } from "@formatjs/intl-displaynames";
import { ensureIntlObject } from "./core.js";

/** Installs `Intl.DisplayNames` onto `globalThis.Intl`. */
export function installDisplayNames(): void {
  ensureIntlObject().DisplayNames = DisplayNames;
}

installDisplayNames();
