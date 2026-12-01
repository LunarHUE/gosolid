// Pieces the router, the server entry and the client entry share. Not part
// of any published entry.
import type { DataDescriptor, JsonValue, ParamRef, SearchRef } from "./index.js";
import { formatQuery, parseQuery } from "./query.js";

/** The `<meta name>` the server writes its build ID into, for the client's `/_data` skew check. */
export const BUILD_ID_META = "solidgo-build-id";

/** A route's or layout's `data` export. */
export type Descriptors = { readonly [key: string]: DataDescriptor };

type InputValue = DataDescriptor["input"][string];

const isParamRef = (value: InputValue): value is ParamRef => typeof value === "object" && value !== null && "$param" in value;
const isSearchRef = (value: InputValue): value is SearchRef => typeof value === "object" && value !== null && "$search" in value;

/**
 * A capability's input with each `param()` replaced by the matched param and
 * each `search()` by the first value of that query param in `search`, or
 * `""` without one, as Go binds them.
 */
export function resolveInput(descriptor: DataDescriptor, params: { readonly [name: string]: string }, search = ""): JsonValue {
  const query = parseQuery(search);
  const input: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(descriptor.input)) {
    if (isParamRef(value)) input[key] = params[value.$param] ?? "";
    else if (isSearchRef(value)) input[key] = query.find(([name]) => name === value.$search)?.[1] ?? "";
    else input[key] = value;
  }
  return input;
}

/** The `/_data` key of the layout at `level` for its own key `key`, as in routes.json. */
export const layoutKey = (level: number, key: string): string => `$layout[${level}].${key}`;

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
 */
export function dataSearch(data: Descriptors, search: string): string {
  const names = new Set<string>();
  for (const descriptor of Object.values(data)) {
    for (const value of Object.values(descriptor.input)) if (isSearchRef(value)) names.add(value.$search);
  }
  if (names.size === 0) return "";
  const pairs = parseQuery(search).filter(([name]) => names.has(name));
  // A copy of its own; toSorted is newer than the lib the package targets.
  // oxlint-disable-next-line unicorn/no-array-sort
  const text = formatQuery(pairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return text === "" ? "" : `?${text}`;
}

/** What the shared cache knows of one layout's data: an id for the values it loads, and its keys. */
export interface LayoutData {
  /** The same for two layouts whose keys call the same capabilities with the same inputs. */
  readonly id: string;
  readonly keys: readonly string[];
}

/** The layout data of each level, or undefined for a layout without data. */
export function layoutData(
  layouts: readonly (Descriptors | undefined)[],
  params: { readonly [name: string]: string },
  search: string,
): (LayoutData | undefined)[] {
  return layouts.map((data) => {
    const entries = Object.entries(data ?? {});
    if (entries.length === 0) return undefined;
    const id = JSON.stringify(entries.map(([key, descriptor]) => [key, descriptor.capability, resolveInput(descriptor, params, search)]));
    return { id, keys: entries.map(([key]) => key) };
  });
}
