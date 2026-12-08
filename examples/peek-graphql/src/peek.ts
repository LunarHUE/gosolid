// Peeks live in the URL: /alerts?p=/machines/m1&p=/alerts/a1 is the alerts
// page with m1 peeked over it and a1 stacked on top. Each peek is a
// <RouterView> whose history is a window onto one ?p= value of the
// browser's history, so the router doesn't know peeks exist.
import type { HistoryLocation, RouterHistory } from "@lunarhue/gosolid/router";
import { createContext, useContext, type Accessor } from "solid-js";

/** How many peeks a URL may stack. webui.MaxPeeks in Go is the same. */
export const MAX_PEEKS = 3;

// Go's webui.Views keeps the same values: a same-origin path, without
// backslashes, control characters or `..` segments. The first bad one ends
// the stack, so the server and the client always render the same peeks.
// oxlint-disable-next-line no-control-regex
const unsafeChar = /[\\\u0000-\u001f\u007f]/;

function safe(path: string): boolean {
  if (!path.startsWith("/") || path.startsWith("//") || unsafeChar.test(path)) return false;
  const pathname = path.replace(/[?#].*$/s, "");
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return !decoded.startsWith("//") && !unsafeChar.test(decoded) && !decoded.split("/").includes("..");
}

// Go's QuickJS runtime has no URL or URLSearchParams, so queries and paths
// are split by hand.
const decode = (text: string): string => {
  try {
    return decodeURIComponent(text.replaceAll("+", " "));
  } catch {
    return "";
  }
};

// The `name=value` pairs of a query string, still encoded.
const pairs = (search: string): string[] => search.replace(/^\?/, "").split("&").filter((pair) => pair !== "");
const nameOf = (pair: string): string => decode(pair.split("=", 1)[0] ?? "");

/** The peeks a query string stacks, bottom first. */
export function peekPaths(search: string): string[] {
  const paths: string[] = [];
  for (const pair of pairs(search)) {
    if (nameOf(pair) !== "p") continue;
    const path = decode(pair.slice(pair.indexOf("=") + 1));
    if (!pair.includes("=") || paths.length === MAX_PEEKS || !safe(path)) break;
    paths.push(path);
  }
  return paths;
}

// Slashes stay as they are, so the URL reads /?p=/machines/m1.
const encode = (path: string): string => encodeURIComponent(path).replaceAll("%2F", "/");

/** `location` with its peeks replaced by `peeks`, as an href. */
export function withPeeks(location: Pick<HistoryLocation, "pathname" | "search" | "hash">, peeks: readonly string[]): string {
  const rest = pairs(location.search).filter((pair) => nameOf(pair) !== "p");
  const query = [...rest, ...peeks.map((path) => `p=${encode(path)}`)].join("&");
  return `${location.pathname}${query === "" ? "" : `?${query}`}${location.hash}`;
}

/** A path's pathname, search and hash. */
export function splitPath(path: string): Pick<HistoryLocation, "pathname" | "search" | "hash"> {
  const hashAt = path.indexOf("#");
  const beforeHash = hashAt === -1 ? path : path.slice(0, hashAt);
  const searchAt = beforeHash.indexOf("?");
  return {
    pathname: searchAt === -1 ? beforeHash : beforeHash.slice(0, searchAt),
    search: searchAt === -1 ? "" : beforeHash.slice(searchAt),
    hash: hashAt === -1 ? "" : path.slice(hashAt),
  };
}

const split = (path: string, idx: number): HistoryLocation => ({ ...splitPath(path), state: undefined, idx });

const hrefOf = (location: HistoryLocation): string => location.pathname + location.search + location.hash;

/**
 * The history of the peek at `index`, over `base`. Moving the peek, as a
 * <Link> inside it does, rewrites its ?p= value and drops the peeks above
 * it; everything else goes to `base`, so Back closes a peek and Forward
 * opens it again.
 */
export function createPeekHistory(base: RouterHistory, index: number): RouterHistory {
  const at = (location: HistoryLocation): HistoryLocation | undefined => {
    const path = peekPaths(location.search)[index];
    return path === undefined ? undefined : split(path, location.idx);
  };
  // What the view was last told it shows. While the peek closes, its view
  // may still ask where it is, and gets this.
  let shown = at(base.location()) ?? split("/", 0);
  const target = (to: string): string => withPeeks(base.location(), [...peekPaths(base.location().search).slice(0, index), to]);
  return {
    location: () => at(base.location()) ?? shown,
    push: (to, state) => base.push(target(to), state),
    replace: (to, state) => base.replace(target(to), state),
    go: (delta) => base.go(delta),
    listen(fn) {
      return base.listen((update) => {
        const next = at(update.location);
        // A closed peek unmounts, and one that didn't move has nothing to load.
        if (next === undefined || hrefOf(next) === hrefOf(shown)) return;
        const previous = shown;
        shown = next;
        fn({ action: update.action, location: next, previous, delta: update.delta });
      });
    },
    beforeLeave: (listener, options) => base.beforeLeave(listener, options),
    guardLeave: (guard, options) => base.guardLeave(guard, options),
    // base belongs to the page view.
    dispose: () => undefined,
  };
}

const withoutPeeks = (location: HistoryLocation): HistoryLocation => ({ ...location, ...splitPath(withPeeks(location, [])) });

/**
 * The page view's history over `base`: the browser's, with ?p= hidden. The
 * page doesn't hear a navigation that only opens, moves or closes peeks,
 * so it stays mounted under them. A navigation of its own to another path
 * closes the peeks; one on the same path, such as a search param it
 * writes, keeps them.
 */
export function createPageHistory(base: RouterHistory): RouterHistory {
  let shown = withoutPeeks(base.location());
  const target = (to: string): string => {
    const now = base.location();
    return splitPath(to).pathname === now.pathname ? withPeeks(splitPath(to), peekPaths(now.search)) : to;
  };
  return {
    location: () => withoutPeeks(base.location()),
    push: (to, state) => base.push(target(to), state),
    replace: (to, state) => base.replace(target(to), state),
    go: (delta) => base.go(delta),
    listen(fn) {
      return base.listen((update) => {
        const next = withoutPeeks(update.location);
        if (hrefOf(next) === hrefOf(shown)) return;
        const previous = shown;
        shown = next;
        fn({ action: update.action, location: next, previous, delta: update.delta });
      });
    },
    beforeLeave: (listener, options) => base.beforeLeave(listener, options),
    guardLeave: (guard, options) => base.guardLeave(guard, options),
    // base belongs to the entry.
    dispose: () => undefined,
  };
}

/** What the app gives every component, inside peeks too, through PeekContext. */
export interface Peeks {
  /** The peeks the URL stacks, bottom first. */
  readonly paths: Accessor<readonly string[]>;
  /** The href that opens `path` as a peek: over the page, or with `stack`, on top of `from` and the peeks under it. */
  href(path: string, stack?: { readonly from: number }): string;
  open(path: string, stack?: { readonly from: number }): Promise<boolean>;
  /** Closes the peek at `index` and the ones above it. */
  close(index: number): Promise<boolean>;
  /** Shows the peek at `index` as the page, with no peeks. */
  promote(index: number): Promise<boolean>;
}

export const PeekContext = createContext<Peeks>();

/** The peeks of the app. Works anywhere under <App>, in the page and in every peek. */
export const usePeeks = (): Peeks => useContext(PeekContext);

/** Which peek the component is in, or null in the page. */
export const PeekIndex = createContext<number | null>(null);
