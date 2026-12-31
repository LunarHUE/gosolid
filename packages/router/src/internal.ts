// Pieces the router, the server entry and the client entry share. Not part
// of any published entry.
import type { HistoryLocation, RouterHistory } from "./history.js";
import type { DataDescriptor, DataRead, JsonValue } from "./index.js";
import { parseQuery, searchFrom } from "./query.js";

/** The `<meta name>` the server writes its build ID into, for the client's `/_data` skew check. */
export const BUILD_ID_META = "gosolid-build-id";

/**
 * The hydration key that says a view on the server rendered the route `id`,
 * so the client loads its modules before it hydrates. It is written from the
 * view, not worked out from the URL, since only the app knows where a view
 * keeps its path.
 */
export const routeKey = (id: string): string => `gosolid:route:${id}`;

/**
 * The routes whose import `hydrateApp` gave up on, though the page has their
 * HTML. A view that hydrates on one keeps that HTML until it has the modules.
 */
export const unloadedRoutes = new WeakSet();

/**
 * The id of the `<template>` the server entry adds when it keeps the fallbacks
 * of the `<Loading>` boundaries it leaves to the client, for `hydrateApp` to clear.
 */
export const KEPT_FALLBACKS_ID = "gosolid-kept-fallbacks";

/**
 * Where `call()` keeps a declaration's ReadAdapter. In the global symbol
 * registry, so two copies of this module agree on it.
 */
export const READ_ADAPTER: unique symbol = Symbol.for("gosolid.readAdapter");

/** A ReadAdapter with its types erased, as the router calls it. */
export type AnyReadAdapter = (read: DataRead<unknown>, input: JsonValue) => unknown;

/** The ReadAdapter `call()` was given for `descriptor`, if any. */
export function readAdapter(descriptor: DataDescriptor): AnyReadAdapter | undefined {
  // Only call() writes the symbol, with an adapter for the same server function.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return (descriptor as { readonly [READ_ADAPTER]?: AnyReadAdapter })[READ_ADAPTER];
}

/** A route's or layout's `route.data`. */
export type Descriptors = { readonly [key: string]: DataDescriptor };

// Only a single-key object is a reference. Other objects can contain references.
function reference(value: Exclude<JsonValue, string | number | boolean | null>): readonly [string, string] | undefined {
  const entries = Object.entries<unknown>(value);
  const entry = entries[0];
  if (entries.length !== 1 || entry === undefined) return undefined;
  const [key, name] = entry;
  return (key === "$param" || key === "$search") && typeof name === "string" ? [key, name] : undefined;
}

function collectSearch(value: JsonValue, names: Set<string>): void {
  if (value === null || typeof value !== "object") return;
  const ref = reference(value);
  if (ref?.[0] === "$search") names.add(ref[1]);
  else for (const child of Object.values<JsonValue>(value)) collectSearch(child, names);
}

/**
 * A server function's input with each `param()` replaced by the matched param and
 * each `query()` by the first value of that query param in `search`, or
 * `""` without one, as Go binds them.
 */
export function resolveInput(descriptor: DataDescriptor, params: { readonly [name: string]: string }, search = ""): JsonValue {
  const query = parseQuery(search);
  function bind(value: JsonValue): JsonValue {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(bind);
    const ref = reference(value);
    if (ref !== undefined) {
      const [key, name] = ref;
      if (key === "$param") return params[name] ?? "";
      return query.find(([candidate]) => candidate === name)?.[1] ?? "";
    }
    return Object.fromEntries(Object.entries<JsonValue>(value).map(([key, child]) => [key, bind(child)]));
  }
  return bind(descriptor.input);
}

/** The `/_data` key of the layout at `level` for its own key `key`, as in routes.json. */
export const layoutKey = (level: number, key: string): string => `$layout[${level}].${key}`;

/** The `/_data` key of the not-found page's own key `key`, for when that page takes the place of another route's. */
export const notFoundKey = (key: string): string => `$not-found.${key}`;

/**
 * What a server render asks Go for to get the not-found page's middleware
 * context, when that page takes the place of another route's. Go answers null
 * when a middleware stopped the request.
 */
export const NOT_FOUND_CONTEXT_KEY = "$not-found";

/** Every key a route loads: the page's as they are, and each layout's as `$layout[i].key`. */
export function routeData(page: Descriptors | undefined, layouts: readonly (Descriptors | undefined)[]): Descriptors {
  const all: Record<string, DataDescriptor> = {};
  layouts.forEach((data, level) => {
    for (const [key, descriptor] of Object.entries(data ?? {})) all[layoutKey(level, key)] = descriptor;
  });
  return { ...all, ...page };
}

/**
 * The part of `search` that `data` reads, as `?a=1&b=2` sorted by name, or
 * `""` when it reads none. A view's data is cached and loaded by its
 * pathname plus this, so a query param no loader reads stays on the client.
 * Without `data`, all of `search`, spelled the same way.
 */
export function dataSearch(data: Descriptors | undefined, search: string): string {
  const names = new Set<string>();
  for (const descriptor of Object.values(data ?? {})) collectSearch(descriptor.input, names);
  const pairs = parseQuery(search).filter(([name]) => data === undefined || names.has(name));
  // A copy of its own; toSorted is newer than the lib the package targets.
  // oxlint-disable-next-line unicorn/no-array-sort
  return searchFrom(pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** What the shared cache knows of one layout's data: an id for the values it loads, and its keys. */
export interface LayoutData {
  /** The same for two layouts with the same own params whose keys call the same server functions with the same inputs. */
  readonly id: string;
  readonly keys: readonly string[];
}

/** The parts of a ClientRoute that say which params belong to a layout. */
interface LayoutRoute {
  readonly path: string;
  readonly layouts?: readonly unknown[];
  readonly layoutIds?: readonly string[];
  readonly rootLayout?: boolean | undefined;
}

/**
 * The matched params in the folder of each of `route`'s layouts, as text to
 * compare: `/orgs/[org]/layout.tsx` has `org`, and not the `id` of a page
 * below it. Without `layoutIds` this is a guess: the params that all of
 * `routes` with the layout have, and that one of them has a segment after,
 * since a param at the end of every path is most likely the page's.
 */
export function layoutParams(route: LayoutRoute, routes: readonly LayoutRoute[], params: { readonly [name: string]: string }): string[] {
  return (route.layouts ?? []).map((layout, level) => {
    const file = route.layoutIds?.[level] ?? (level === 0 && route.rootLayout === true ? "" : undefined);
    const paths = routes.filter((other) => other.layouts?.includes(layout)).map((other) => other.path);
    const own = ([name]: readonly [string, string]): boolean =>
      file === undefined
        ? paths.every((path) => path.includes(`{${name}}`)) && paths.some((path) => path.includes(`{${name}}/`))
        : file.includes(`[${name}]`) || file.includes(`...${name}]`);
    return JSON.stringify(Object.entries(params).filter(own));
  });
}

/**
 * The layout data of each level, or undefined for a layout without data.
 * `own` is each level's `layoutParams`. They count even when no input reads
 * them, since a loader can read what the middleware made of them.
 */
export function layoutData(
  layouts: readonly (Descriptors | undefined)[],
  own: readonly string[],
  params: { readonly [name: string]: string },
  search: string,
): (LayoutData | undefined)[] {
  return layouts.map((data, level) => {
    const entries = Object.entries(data ?? {});
    if (entries.length === 0) return undefined;
    const id = JSON.stringify([own[level], entries.map(([key, descriptor]) => [key, descriptor.call, resolveInput(descriptor, params, search)])]);
    return { id, keys: entries.map(([key]) => key) };
  });
}

/**
 * The histories that drive the global window, whose entries the browser keeps
 * across page loads. Each has a function that takes the browser back to the
 * page's entry, or returns undefined if it is there. It drops a leave prompt
 * for Back or Forward.
 */
export const browserHistories = new WeakMap<RouterHistory, () => Promise<void> | undefined>();

/**
 * For a history that knows more than the server was sent: its location as
 * the server rendered it, without the `#hash` and state no request carries.
 */
export const serverLocations = new WeakMap<RouterHistory, (location: HistoryLocation) => HistoryLocation>();

/** The histories whose entries are another history's too, with one state for both. */
export const sharedEntries = new WeakSet<RouterHistory>();

const viewsByHistory = new WeakMap<RouterHistory, Set<() => boolean>>();

/** Tells the scroll manager about a view that follows `history`. `loading` is whether a navigation of it still loads. Returns a function that removes it. */
export function trackView(history: RouterHistory, loading: () => boolean): () => void {
  const views = viewsByHistory.get(history) ?? new Set();
  viewsByHistory.set(history, views);
  views.add(loading);
  return () => {
    views.delete(loading);
  };
}

/** Whether a view that follows `history` is still loading, or undefined if there is no view. */
export function viewsLoading(history: RouterHistory): boolean | undefined {
  const views = viewsByHistory.get(history);
  return views === undefined || views.size === 0 ? undefined : [...views].some((loading) => loading());
}

/** Whether `value` is an object and not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
