// Typed URLs for the routes in RouteRegistry. A route's id is its URL with
// `[name]` for a param, `[...name]` for a splat and `[[...name]]` for an
// optional catch-all, so `href` fills the id in with the params and appends
// the search and hash.
//
// Pure TypeScript: no Solid, no DOM, safe to run anywhere.
import { canonicalPath } from "./canonical.js";
import type { RouteRegistry } from "./index.js";
import { formatQuery, type QueryPair } from "./query.js";

/** The id of a route in RouteRegistry, such as `/machines/[id]`. */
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

/** The URL parts of a route, past its id. `params` is required when the route has any. */
export type HrefOptions<Route extends RouteId> = ({} extends RouteParams<Route>
  ? { readonly params?: RouteParams<Route> }
  : { readonly params: RouteParams<Route> }) & {
  /** Written as the query string. Keys left out keep the schema's defaults. */
  readonly search?: { readonly [Key in keyof RouteSearch<Route>]?: RouteSearch<Route>[Key] };
  /** With or without the leading `#`. */
  readonly hash?: string;
};

/** The rest arguments after a route id: optional when the route has no params. */
export type HrefArgs<Route extends RouteId, Extra = {}> = {} extends RouteParams<Route>
  ? [options?: HrefOptions<Route> & Extra]
  : [options: HrefOptions<Route> & Extra];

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
    const json: unknown = "toJSON" in value && typeof value.toJSON === "function" ? value.toJSON(key) : value;
    // An invalid Date gives null and writes nothing.
    if (json !== undefined && json !== null) query.push([key, typeof json === "string" ? json : JSON.stringify(json)]);
  } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    query.push([key, String(value)]);
  }
}

function fillRoute(route: string, params: { readonly [name: string]: unknown }): string {
  const parts = route.split("/");
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? "";
    if (i === parts.length - 1 && part.startsWith("[[...") && part.endsWith("]]") && part.length > 7) {
      const name = part.slice(5, -2);
      const value = params[name];
      if (value !== undefined && value !== "") out.push(encodeParam(route, name, value, true));
      continue;
    }
    if (part.startsWith("[...") && part.endsWith("]") && part.length > 5) {
      const name = part.slice(4, -1);
      out.push(encodeParam(route, name, params[name], true));
      continue;
    }
    if (part.startsWith("[") && part.endsWith("]") && part.length > 2) {
      const name = part.slice(1, -1);
      out.push(encodeParam(route, name, params[name], false));
      continue;
    }
    out.push(part);
  }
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
  const text = formatQuery(query);
  return text === "" ? "" : `?${text}`;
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
