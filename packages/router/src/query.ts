// Query strings and paths without `URL` or `URLSearchParams`. quickjs-ng,
// which renders pages on the Go server, has neither, and the router runs the
// same code there and in the browser, so both build the same hrefs.

/** One `key=value` pair of a query string. */
export type QueryPair = readonly [key: string, value: string];

// Percent-decodes `text`, leaving it as it is if it isn't valid UTF-8.
function decode(text: string): string {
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

/** The parts of a path. `search` and `hash` keep their `?` and `#`, or are empty. */
export interface PathParts {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

function splitPath(path: string): PathParts {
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

// Drops `.` segments and lets `..` remove the one before it.
function normalize(pathname: string): string {
  const out: string[] = [];
  const segments = pathname.split("/");
  for (const [i, segment] of segments.entries()) {
    if (segment === ".") {
      if (i === segments.length - 1) out.push("");
    } else if (segment === "..") {
      if (out.length > 1) out.pop();
      if (i === segments.length - 1) out.push("");
    } else {
      out.push(segment);
    }
  }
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
