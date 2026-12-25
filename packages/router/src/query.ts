// Query strings and paths without `URL` or `URLSearchParams`. quickjs-ng,
// which renders pages on the Go server, has neither, and the router runs the
// same code there and in the browser, so both build the same hrefs.

/** One `key=value` pair of a query string. */
export type QueryPair = readonly [key: string, value: string];

/** Percent-decodes `text`, leaving it as it is if it isn't valid UTF-8. */
export function decode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * The pairs of a query string, with or without its `?`, decoded the way
 * `URLSearchParams` decodes them: `+` is a space and `%XX` a byte.
 */
export function parseQuery(search: string): QueryPair[] {
  const text = search.startsWith("?") ? search.slice(1) : search;
  const pairs: QueryPair[] = [];
  for (const part of text.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = eq === -1 ? part : part.slice(0, eq);
    const value = eq === -1 ? "" : part.slice(eq + 1);
    pairs.push([decode(key.replaceAll("+", " ")), decode(value.replaceAll("+", " "))]);
  }
  return pairs;
}

// application/x-www-form-urlencoded, as URLSearchParams writes it:
// encodeURIComponent leaves !'()~ alone, the form encoding doesn't, and a
// space is a +.
function encode(text: string): string {
  return encodeURIComponent(text)
    .replace(/[!'()~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll("%20", "+");
}

/** A query string, without its `?`, the same as `URLSearchParams` would write for `pairs`. */
export function formatQuery(pairs: readonly QueryPair[]): string {
  return pairs.map(([key, value]) => `${encode(key)}=${encode(value)}`).join("&");
}

/** `pairs` as the search part of a URL: a query string with its `?`, or empty without pairs. */
export function searchFrom(pairs: readonly QueryPair[]): string {
  return pairs.length === 0 ? "" : `?${formatQuery(pairs)}`;
}

/** The parts of a path. `search` and `hash` keep their `?` and `#`, or are empty. */
export interface PathParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

/** Splits a same-origin path. A `?` or `#` with nothing after it is dropped. */
export function splitPath(path: string): PathParts {
  const hashAt = path.indexOf("#");
  const hash = hashAt === -1 ? "" : path.slice(hashAt);
  const rest = hashAt === -1 ? path : path.slice(0, hashAt);
  const queryAt = rest.indexOf("?");
  return {
    pathname: queryAt === -1 ? rest : rest.slice(0, queryAt),
    search: queryAt === -1 || queryAt === rest.length - 1 ? "" : rest.slice(queryAt),
    hash: hash === "#" ? "" : hash,
  };
}

// Escapes one path segment, decoded once. One that isn't valid UTF-8 stays as
// it is, and so does an escaped dot segment, which would turn into a real one.
function segmentKey(segment: string): string {
  try {
    const text = decodeURIComponent(segment);
    if (text === "." || text === "..") return segment;
    // Go's EscapedPath, URL and href() all leave these alone.
    return encodeURIComponent(text).replace(/%(?:24|26|2B|2C|3A|3B|3D|40)/g, decodeURIComponent);
  } catch {
    return segment;
  }
}

/**
 * The one spelling of `path`'s pathname that views, contexts and data are
 * looked up by, with any query kept: `/orgs/café` and `/orgs/caf%C3%A9` are
 * one path. Go names views by the escaped form, and a query view's location
 * may hold either. An escaped slash stays escaped, so `/a%2Fb` isn't `/a/b`.
 */
export function pathKey(path: string): string {
  return path.replace(/^[^?]*/, (pathname) => pathname.split("/").map(segmentKey).join("/"));
}

// Drops `.` segments and lets `..` remove the one before it.
function normalize(pathname: string): string {
  const out: string[] = [];
  for (const segment of pathname.split("/")) {
    if (segment === "..") {
      if (out.length > 1) out.pop();
    } else if (segment !== ".") {
      out.push(segment);
    }
  }
  // A final dot segment names a folder, so its slash stays.
  if (/(^|\/)\.\.?$/.test(pathname)) out.push("");
  const joined = out.join("/");
  return joined.startsWith("/") ? joined : `/${joined}`;
}

/**
 * Resolves `to` against `from`, both same-origin paths, the way `new URL(to,
 * origin + from)` would for the paths a router sees: an absolute path, a
 * relative one, a query alone or a hash alone.
 */
export function resolvePath(to: string, from: string): PathParts {
  const base = splitPath(from);
  if (to === "") return { ...base, hash: "" };
  if (to.startsWith("#")) return { ...base, hash: to === "#" ? "" : to };
  if (to.startsWith("?")) return { ...splitPath(base.pathname + to) };
  const target = splitPath(to);
  const dir = base.pathname.slice(0, base.pathname.lastIndexOf("/") + 1);
  const pathname = normalize(to.startsWith("/") ? target.pathname : dir + target.pathname);
  return { ...target, pathname };
}
