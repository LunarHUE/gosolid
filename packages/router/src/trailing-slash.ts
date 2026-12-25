// The app's trailing-slash policy. Go's `gosolid.WithTrailingSlash` sets it
// and passes it to each server render. The page carries it to the browser
// through Solid's hydration channel, so both sides build the same URLs.
import { getHydrationWriter, isServer, takeHydrationValue } from "@solidjs/web";
import { setCanonicalPath } from "./canonical.js";
import { allRoutePaths, pagePath, type MatchableRoute, type TrailingSlash } from "./match.js";

const TRAILING_SLASH_KEY = "gosolid:trailing-slash";

let current: TrailingSlash = "redirect";

/**
 * Makes `href()`, links and histories follow `policy` for `routes`. Without
 * `policy`, the browser takes the one the page carries, and otherwise the
 * last one applied stays. A dev server bundle's `routes` may leave some of the
 * app's out, and the policy still holds for links to those.
 */
export function applyTrailingSlash(routes: readonly MatchableRoute[], policy?: TrailingSlash): void {
  // The server's build of takeHydrationValue gives undefined.
  const taken = takeHydrationValue<TrailingSlash>(TRAILING_SLASH_KEY);
  const next = policy ?? (taken?.status === "resolved" ? taken.value : undefined);
  if (next !== undefined) current = next;
  const applied = current;
  const paths = allRoutePaths(routes);
  setCanonicalPath((pathname) => pagePath(paths, pathname, applied));
}

/** Sends the policy with the page. The default isn't written. */
export function publishTrailingSlash(): void {
  if (isServer && current !== "redirect") getHydrationWriter()?.write(TRAILING_SLASH_KEY, current);
}
