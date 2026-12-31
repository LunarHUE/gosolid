// Typed URLs for the routes in RouteRegistry. A route's id is its URL with
// `[name]` for a param, `[...name]` for a splat and `[[...name]]` for an
// optional catch-all, so `href` fills the id in with the params and appends
// the search and hash.
//
// Pure TypeScript: no Solid, no DOM, safe to run anywhere.
import { canonicalPath } from "./canonical.js";
import type { RouteRegistry } from "./index.js";
import { searchFrom, type QueryPair } from "./query.js";

/**
 * The id of a route in RouteRegistry, such as `/machines/[id]`. It is the
 * route's folder path, not a URL, so an optional catch-all keeps its last
 * segment: link to `/docs` with `"/docs/[[...slug]]"` and leave `slug` out.
 */
export type RouteId = Extract<keyof RouteRegistry, string>;

/** The params a route takes. */
export type RouteParams<Route extends RouteId> = RouteRegistry[Route] extends { readonly params: infer Params } ? Params : {};

/** The parsed search a route's `search` schema gives. */
export type RouteSearch<Route extends RouteId> = RouteRegistry[Route] extends { readonly search: infer Search } ? Search : {};

/**
 * The route's effective `route.meta`: its layouts' and its own merged, with
 * literal values kept. A page's key replaces its layouts', so
 * `presentation: false` opts out of a layout's `"drawer"`. A key nobody sets
 * isn't there. The page of a `page.client.tsx` route adds nothing, as at run time.
 */
export type RouteMeta<Route extends RouteId> = RouteRegistry[Route] extends { readonly meta: infer Meta } ? Meta : {};

/**
 * The `RouteContract` type a page exports, as the page wrote it, or undefined
 * when it exports none. The router never reads it. Its fields are the app's own,
 * such as the input an edit form takes and the result it gives back. Test for a
 * field with `"input" extends keyof RouteContract<Route>`.
 */
export type RouteContract<Route extends RouteId> = RouteRegistry[Route] extends { readonly contract: infer Contract } ? Contract : undefined;

/** A search value `href` can write. An array repeats the key. */
export type SearchValue = string | number | boolean | null | undefined | readonly (string | number | boolean)[];

declare const noSearchSchema: unique symbol;

/**
 * Named in the type error for `search` on a route without a search schema. No
 * value has this type. To fix the error, declare the query params the route
 * takes in its page: `defineRoute({ search: v.object({ q: v.optional(v.string()) }) })`.
 * A loader that reads `query("q")` doesn't declare one.
 */
export interface RouteHasNoSearchSchema {
  readonly [noSearchSchema]: never;
}

/**
 * The type `href` takes for one search key. Only NoSearch has a string index
 * of never, and its keys get the type that names the missing schema.
 */
type HrefSearchValue<Key, Value> = string extends Key ? ([Value] extends [never] ? RouteHasNoSearchSchema | undefined : Value) : Value;

/** The URL parts of a route, past its id. `params` is required when the route has any. */
export type HrefOptions<Route extends RouteId> = ({} extends RouteParams<Route>
  ? { readonly params?: RouteParams<Route> }
  : { readonly params: RouteParams<Route> }) & {
  /** Written as the query string. Keys left out keep the schema's defaults. */
  readonly search?: { readonly [Key in keyof RouteSearch<Route>]?: HrefSearchValue<Key, RouteSearch<Route>[Key]> };
  /** With or without the leading `#`. */
  readonly hash?: string;
};

/** The rest arguments after a route id: optional when the route has no params. */
export type HrefArgs<Route extends RouteId, Extra = {}> = {} extends RouteParams<Route>
  ? [options?: HrefOptions<Route> & Extra]
  : [options: HrefOptions<Route> & Extra];

/** The ids of the routes that need no params. */
type PlainRouteId = { [Route in RouteId]: {} extends RouteParams<Route> ? Route : never }[RouteId];

/**
 * Where `navigate.back()` goes when the view has no known entry to go back to:
 * the id of a route that needs no params, or `{ to, params, search, hash }`,
 * checked like `href`. With `to: "."` the view keeps its path, and its query
 * too unless `search` is given.
 */
export type BackDestination =
  | PlainRouteId
  | "."
  | { [Route in RouteId]: { readonly to: Route } & HrefOptions<Route> }[RouteId]
  | { readonly to: "."; readonly params?: never; readonly search?: { readonly [key: string]: unknown }; readonly hash?: string };

type ParamName<Route extends RouteId> = Route extends RouteId ? (string extends keyof RouteParams<Route> ? never : keyof RouteParams<Route>) : never;

/** What a `route.back` function gets. */
export interface BackArgs<Search> {
  /**
   * The matched params. A route file's types don't know its own id, so every
   * param name of the app is here. Read only those in the file's own path.
   */
  readonly params: { readonly [Name in ParamName<RouteId>]: string };
  /** The query, parsed with the page's schema. */
  readonly search: Search;
}

/** A route's `back`: a destination, or a function of the match that returns one, or undefined for the next layout's. */
export type RouteBack<Search> = BackDestination | ((args: BackArgs<Search>) => BackDestination | undefined);

/** The parts of HrefOptions `buildHref` reads, without the route typing. */
export interface UntypedHrefOptions {
  readonly params?: { readonly [name: string]: unknown } | undefined;
  readonly search?: { readonly [name: string]: unknown } | undefined;
  readonly hash?: string | undefined;
}

function encodeParam(route: string, name: string, value: unknown, splat: boolean): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error(`gosolid[GS505]: href("${route}") needs the param ${name}`);
  }
  const text = String(value);
  return splat ? text.split("/").map(encodeURIComponent).join("/") : encodeURIComponent(text);
}

export function appendSearch(query: QueryPair[], key: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value) appendSearch(query, key, item);
  } else if (typeof value === "object") {
    // A Date, or anything else whose JSON is a string, is written as that string, without its quotes.
    const json = JSON.stringify(value);
    // An invalid Date gives null and writes nothing.
    if (json !== undefined && json !== "null") query.push([key, json.startsWith('"') ? String(JSON.parse(json)) : json]);
  } else if (typeof value !== "function" && typeof value !== "symbol") {
    // Only the other primitives are left.
    // oxlint-disable-next-line typescript/no-base-to-string
    query.push([key, String(value)]);
  }
}

function fillRoute(route: string, params: { readonly [name: string]: unknown }): string {
  const out = route.split("/").flatMap((part, i, parts) => {
    const optional = i === parts.length - 1 ? /^\[\[\.{3}(.+)\]\]$/s.exec(part)?.[1] : undefined;
    if (optional !== undefined) {
      const value = params[optional];
      return value === undefined || value === "" ? [] : encodeParam(route, optional, value, true);
    }
    const [, splat, name] = /^\[(\.{3})?(.+)\]$/s.exec(part) ?? [];
    return name === undefined ? part : encodeParam(route, name, params[name], splat !== undefined);
  });
  return out.join("/") || "/";
}

/** Fills in a route id without checking it against RouteRegistry. */
export function buildHref(route: string, options: UntypedHrefOptions = {}): string {
  const params = options.params ?? {};
  // An optional catch-all left out or "" drops its segment with the slash before it.
  const path = canonicalPath(fillRoute(route, params));
  return path + formatSearch(options.search) + formatHash(options.hash);
}

/** `search` as a query string with its `?`, or empty when it writes no pairs. */
export function formatSearch(search: { readonly [name: string]: unknown } = {}): string {
  const query: QueryPair[] = [];
  for (const [key, value] of Object.entries(search)) appendSearch(query, key, value);
  return searchFrom(query);
}

/** `hash` with its `#`, or empty. */
export function formatHash(hash: string | undefined): string {
  return hash === undefined || hash === "" ? "" : hash.startsWith("#") ? hash : `#${hash}`;
}

/**
 * The URL of `route` with its params, search and hash:
 * `href("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" } })`
 * is `/machines/m1?tab=logs`. Params are percent-encoded; a splat keeps its slashes.
 * An optional catch-all's param may be left out: `href("/docs/[[...slug]]")` is `/docs`.
 * With Go's `TrailingSlashAlways` the path ends in a slash. A call at module scope can
 * run before the app starts, when the policy isn't known, so call it where you render.
 */
export function href<const Route extends RouteId>(route: Route, ...[options]: HrefArgs<Route>): string {
  // HrefOptions is UntypedHrefOptions with the route's own keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return buildHref(route, options as UntypedHrefOptions | undefined);
}
