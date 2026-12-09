import ListFormat from "@formatjs/intl-listformat";
import { ensureIntlObject } from "./core.js";

/** Installs `Intl.ListFormat` onto `globalThis.Intl`. */
export function installListFormat(): void {
  ensureIntlObject().ListFormat = ListFormat;
}

installListFormat();
