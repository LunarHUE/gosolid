// Matches a pathname against Go `net/http` patterns such as `/machines/{id}`
// and `/docs/{path...}`. As in Go, `/docs/{path...}` matches `/docs/` and
// below but not `/docs`, unless the route is an optional catch-all. The route
// scanner already rejects patterns that conflict, so when two match, the one
// with a literal segment where the other has a param is the more specific, as
// in Go.

/** A route pattern, split once. */
export interface CompiledPattern {
  readonly pattern: string;
  readonly segments: readonly Segment[];
}

type Segment =
  | { readonly kind: "static"; readonly value: string }
  | { readonly kind: "param"; readonly name: string }
  /** `optional`: the pattern also matches without this segment, as `[[...name]]` does. */
  | { readonly kind: "splat"; readonly name: string; readonly optional: boolean }
  /** `{$}`, or a pattern ending in `/`: the path ends here, with a trailing slash. */
  | { readonly kind: "end" };

function split(path: string): string[] {
  return path.split("/").slice(1);
}

/**
 * Splits `pattern` into segments. With `optionalSplat`, a final `{name...}`
 * also matches when the path stops before it, with `name` set to `""`.
 */
export function compilePattern(pattern: string, optionalSplat = false): CompiledPattern {
  const segments = split(pattern).map((part, i, parts): Segment => {
    if (part === "{$}" || (part === "" && i === parts.length - 1)) return { kind: "end" };
    const param = /^\{([^}.]+)(\.\.\.)?\}$/.exec(part);
    if (param?.[1] === undefined) return { kind: "static", value: part };
    return param[2] === undefined ? { kind: "param", name: param[1] } : { kind: "splat", name: param[1], optional: optionalSplat };
  });
  return { pattern, segments };
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}

/**
 * The params `pathname` gives `compiled`, or undefined when it doesn't match.
 * A pattern ending in `/` matches only itself, as in Go's route matcher.
 */
export function matchPattern(compiled: CompiledPattern, pathname: string): Record<string, string> | undefined {
  const parts = split(pathname);
  const params: Record<string, string> = {};
  const { segments } = compiled;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    const part = parts[i];
    if (segment === undefined) break;
    switch (segment.kind) {
      case "splat":
        if (part === undefined && !segment.optional) return undefined;
        params[segment.name] = parts.slice(i).map(decode).join("/");
        return params;
      case "end":
        return part === "" && i === parts.length - 1 ? params : undefined;
      case "param":
        if (part === undefined || part === "") return undefined;
        params[segment.name] = decode(part);
        break;
      case "static":
        if (part === undefined || decode(part) !== segment.value) return undefined;
        break;
    }
  }
  return parts.length === segments.length ? params : undefined;
}

function rank(segment: Segment | undefined): number {
  if (segment === undefined) return -1;
  if (segment.kind === "static" || segment.kind === "end") return 2;
  return segment.kind === "param" ? 1 : 0;
}

/** Negative when `a` is more specific than `b`. */
export function compareSpecificity(a: CompiledPattern, b: CompiledPattern): number {
  const length = Math.max(a.segments.length, b.segments.length);
  for (let i = 0; i < length; i += 1) {
    const diff = rank(b.segments[i]) - rank(a.segments[i]);
    if (diff !== 0) return diff;
  }
  return 0;
}

// ---------------------------------------------------------------------------
// Route tables.
// ---------------------------------------------------------------------------

/**
 * The id of the route `not-found.tsx` makes. It is the fallback for a path no
 * other route matches, so `matchRoutes` never matches it by path.
 */
export const NOT_FOUND_ROUTE_ID = "not-found";

/** What `matchRoutes` needs of a route. */
export interface MatchableRoute {
  readonly id: string;
  readonly path: string;
  /** Set for a `[[...name]]` route: `path` also matches without its final `{name...}`. */
  readonly optionalSplat?: boolean | undefined;
}

const tables = new WeakMap<readonly MatchableRoute[], readonly { readonly index: number; readonly pattern: CompiledPattern }[]>();

function tableOf(routes: readonly MatchableRoute[]): readonly { readonly index: number; readonly pattern: CompiledPattern }[] {
  const cached = tables.get(routes);
  if (cached !== undefined) return cached;
  const table = routes.flatMap((route, index) => (route.id === NOT_FOUND_ROUTE_ID ? [] : [{ index, pattern: compilePattern(route.path, route.optionalSplat === true) }]));
  table.sort((a, b) => compareSpecificity(a.pattern, b.pattern));
  tables.set(routes, table);
  return table;
}

interface Found<Route> {
  readonly route: Route;
  readonly params: Record<string, string>;
}

/**
 * The route `pathname` matches and its params, as Go picks it: the most
 * specific pattern wins. A trailing slash is dropped, unless the route's own
 * path ends in one or nothing matches without it, such as `/docs/` for
 * `/docs/{path...}`. The not-found route never matches here.
 */
export function matchRoutes<Route extends MatchableRoute>(routes: readonly Route[], pathname: string): Found<Route> | undefined {
  const exact = matchExact(routes, pathname);
  if (pathname === "/" || !pathname.endsWith("/") || (exact !== undefined && /\/(\{\$\})?$/.test(exact.route.path))) return exact;
  return matchExact(routes, pathname.slice(0, -1)) ?? exact;
}

function matchExact<Route extends MatchableRoute>(routes: readonly Route[], pathname: string): Found<Route> | undefined {
  for (const { index, pattern } of tableOf(routes)) {
    const params = matchPattern(pattern, pathname);
    const route = routes[index];
    if (params !== undefined && route !== undefined) return { route, params };
  }
  return undefined;
}

/**
 * Where a dev server bundle with only some of the app's routes keeps the paths
 * of all of them, on its route table. `@lunarhue/gosolid-vite` writes it, so
 * the symbol is in the global registry.
 */
export const ROUTE_PATHS: unique symbol = Symbol.for("gosolid.routePaths");

interface PartialTable {
  readonly [ROUTE_PATHS]?: readonly MatchableRoute[] | undefined;
}

/** Every route of the app `routes` belongs to: `routes` itself, unless the table is a part of a larger one. */
export function allRoutePaths(routes: readonly MatchableRoute[] & PartialTable): readonly MatchableRoute[] {
  return routes[ROUTE_PATHS] ?? routes;
}

/** `routes`, a copy of `from`, with the paths `from` keeps of the app's other routes. */
export function withRoutePaths<Route>(routes: readonly Route[], from: readonly MatchableRoute[] & PartialTable): readonly Route[] {
  const paths = from[ROUTE_PATHS];
  return paths === undefined ? routes : Object.defineProperty(routes, ROUTE_PATHS, { value: paths });
}

/**
 * Which spelling of a page's path is canonical, as Go's
 * `gosolid.WithTrailingSlash` sets it: `redirect` drops the trailing slash,
 * `always` adds it, and `preserve` keeps the path as it was asked for.
 */
export type TrailingSlash = "redirect" | "always" | "preserve";

/**
 * The canonical spelling of `pathname` under `policy`, the same as Go's
 * `Matcher.pagePath`. A path no route matches, and one of two routes that
 * differ only in the slash, stay as they are.
 */
export function pagePath(routes: readonly MatchableRoute[], pathname: string, policy: TrailingSlash): string {
  if (policy === "preserve" || pathname === "/") return pathname;
  const always = policy === "always";
  if (pathname.endsWith("/") === always) return pathname;
  const bare = always ? pathname : pathname.slice(0, -1);
  const slashed = `${bare}/`;
  const bareRoute = matchExact(routes, bare)?.route;
  const slashedRoute = matchRoutes(routes, slashed)?.route;
  // `/docs/{path...}` matches only with the slash, so `always` may add one that `redirect` can't drop.
  const same = slashedRoute !== undefined && (bareRoute === slashedRoute || (always && bareRoute === undefined));
  if (!same) return pathname;
  return always ? slashed : bare;
}

/** The route `not-found.tsx` makes, if the table has one. */
export function notFoundRoute<Route extends MatchableRoute>(routes: readonly Route[]): Route | undefined {
  return routes.find((route) => route.id === NOT_FOUND_ROUTE_ID);
}
