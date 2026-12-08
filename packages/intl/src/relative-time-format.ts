import RelativeTimeFormat from "@formatjs/intl-relativetimeformat";
import { ensureIntlObject } from "./core.js";

/** Installs `Intl.RelativeTimeFormat` onto `globalThis.Intl`. */
export function installRelativeTimeFormat(): void {
  ensureIntlObject().RelativeTimeFormat = RelativeTimeFormat;
}

installRelativeTimeFormat();
