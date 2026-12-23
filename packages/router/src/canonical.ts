// The spelling of a page's path that the app's trailing-slash policy wants.
// `href()` takes no router and a history knows no routes, so both ask here.
// `applyTrailingSlash` installs the function when the app starts. This file
// imports nothing, so `href()` doesn't pull the route matcher into its entry.

let canonicalize = (pathname: string): string => pathname;

/** The canonical spelling of `pathname`, or `pathname` itself before the app starts. */
export function canonicalPath(pathname: string): string {
  return canonicalize(pathname);
}

/**
 * The pathname a navigation from `current` to `next` shows. A move that stays
 * on the path, such as a new query or hash, keeps the spelling Go served it at.
 */
export function navigationPath(next: string, current: string): string {
  return next === current ? next : canonicalize(next);
}

export function setCanonicalPath(fn: (pathname: string) => string): void {
  canonicalize = fn;
}
