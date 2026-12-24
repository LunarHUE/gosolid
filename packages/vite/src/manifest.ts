import type { ScannedRoute, ScannedRoutes } from "./routes.js";

// These mirror the routes.json types in @lunarhue/gosolid, which a type test
// holds them to. The plugin keeps its own copy so it needs no runtime
// dependency on the router.

/** A JSON value. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Stands for a matched route param in a capability's input. */
export interface ParamRef {
  readonly $param: string;
}

/** Stands for a query param in a capability's input. `query("page")` returns one. */
export interface QueryRef {
  readonly $search: string;
}

/** One `data` entry of a route: which capability loads it, and with what input. */
export interface DataDescriptor {
  readonly capability: string;
  readonly input: { readonly [key: string]: JsonValue | ParamRef | QueryRef };
  /** Set by `optional()`: a failure of the key doesn't fail the page. */
  readonly optional?: true;
}

/** One route in routes.json. */
export interface RouteEntry {
  readonly id: string;
  readonly path: string;
  readonly params: readonly string[];
  /** Set when the route ends in `[[...name]]`, so it also matches the path without that segment. */
  readonly optionalSplat?: true;
  readonly module: string;
  readonly layouts: readonly string[];
  /** The merged meta of the layouts and page. Go runs the middlewares in key order: outer layouts first, the page last. */
  readonly meta: { readonly [middleware: string]: JsonValue };
  /** The page's keys, and each layout's as `$layout[i].key`. */
  readonly data: { readonly [key: string]: DataDescriptor };
}

/** The route table the Go server embeds. */
export interface RouteManifest {
  readonly version: 1;
  readonly routes: readonly RouteEntry[];
}

/**
 * The exports of one route or layout module, as loaded. Only `route` counts.
 * A `meta` or `data` export is the old way to declare them and fails the
 * build, so a page's auth rule is never dropped without a word.
 */
export interface RouteModuleExports {
  /** What `defineRoute` returned: `meta` and `data` go in routes.json. */
  readonly route?: unknown;
  readonly meta?: unknown;
  readonly data?: unknown;
}

/**
 * Returns the exports of a page or layout module, by its path relative to the
 * app root, or undefined when it has none to give. The build passes modules it
 * loaded through Vite. Tests pass plain objects.
 */
export type ReadRouteModule = (module: string) => RouteModuleExports | undefined;

// The Go server accepts middleware and capability names of this form.
const validName = /^[A-Za-z][A-Za-z0-9_-]*(\.[A-Za-z][A-Za-z0-9_-]*)*$/;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/**
 * A copy of `value` as JSON, or an error naming `where` if it holds anything
 * JSON can't. With `params`, every `{ $param }` must name one of them, and a
 * `{ $search }` passes through.
 */
function toJson(value: unknown, where: string, params?: readonly string[]): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw new Error(`gosolid[GS301]: ${where} is ${value}, which JSON can't hold.`);
  }
  if (Array.isArray(value)) return value.map((item: unknown, i) => toJson(item, `${where}[${i}]`, params));
  if (isRecord(value)) {
    const keys = Object.keys(value);
    const ref = value.$param;
    if (params !== undefined && keys.length === 1 && typeof ref === "string") {
      if (!params.includes(ref)) {
        const has = params.length === 0 ? "no params" : `the params ${params.join(", ")}`;
        throw new Error(`gosolid[GS302]: ${where} refers to the param "${ref}", but the route has ${has}.`);
      }
      return { $param: ref };
    }
    const query = value.$search;
    if (params !== undefined && keys.length === 1 && typeof query === "string") {
      if (query === "") throw new Error(`gosolid[GS303]: ${where} reads a query param with an empty name.`);
      return { $search: query };
    }
    // fromEntries defines keys as own properties, so "__proto__" stays a plain key.
    return Object.fromEntries(keys.map((key) => [key, toJson(value[key], `${where}.${key}`, params)]));
  }
  const kind = value === undefined ? "undefined" : typeof value === "object" ? "an object that isn't plain" : `a ${typeof value}`;
  throw new Error(`gosolid[GS301]: ${where} is ${kind}, which JSON can't hold.`);
}

/** The module's `route` export, checked to be a plain object. */
function routeOf(module: string, exports: RouteModuleExports | undefined): { readonly meta?: unknown; readonly data?: unknown } {
  for (const name of ["meta", "data"] as const) {
    if (exports?.[name] !== undefined) {
      throw new Error(`gosolid[GS311]: ${module}: move export ${name} into export const route = defineRoute({ ${name} }).`);
    }
  }
  const route = exports?.route;
  if (route === undefined) return {};
  if (!isRecord(route)) throw new Error(`gosolid[GS312]: ${module}: export route must be a plain object, as defineRoute returns.`);
  return route;
}

function readMeta(module: string, meta: unknown, into: Map<string, JsonValue>): void {
  if (meta === undefined) return;
  if (!isRecord(meta)) throw new Error(`gosolid[GS304]: ${module}: route.meta must be a plain object.`);
  // Go runs one level's middlewares alphabetically. Names are ASCII, so this
  // is the order Go sorts them in.
  const names = Object.keys(meta);
  names.sort();
  for (const name of names) {
    if (!validName.test(name)) throw new Error(`gosolid[GS305]: ${module}: meta key "${name}" is not a valid middleware name.`);
    into.set(name, toJson(meta[name], `${module}: meta.${name}`));
  }
}

// `prefix` goes before each key in routes.json: "" for the page, `$layout[i].`
// for the layout at index i.
function readData(module: string, data: unknown, params: readonly string[], prefix = ""): [string, DataDescriptor][] {
  if (data === undefined) return [];
  if (!isRecord(data)) throw new Error(`gosolid[GS306]: ${module}: route.data must be a plain object.`);
  return Object.entries(data).map(([key, descriptor]): [string, DataDescriptor] => {
    const where = `${module}: data.${key}`;
    if (key === "") throw new Error(`gosolid[GS307]: ${module}: data has an empty key.`);
    if (key.startsWith("$")) throw new Error(`gosolid[GS308]: ${where}: keys starting with "$" are reserved.`);
    if (!isRecord(descriptor) || typeof descriptor.capability !== "string" || !isRecord(descriptor.input)) {
      throw new Error(`gosolid[GS309]: ${where} must be { capability, input }, as cap() returns.`);
    }
    if (!validName.test(descriptor.capability)) {
      throw new Error(`gosolid[GS310]: ${where}: "${descriptor.capability}" is not a valid capability name.`);
    }
    if (descriptor.optional !== undefined && descriptor.optional !== true) {
      throw new Error(`gosolid[GS309]: ${where}: optional must be true or left out, as optional() sets it.`);
    }
    const input = Object.entries(descriptor.input).map(([field, value]) => [field, toJson(value, `${where}.input.${field}`, params)] as const);
    return [prefix + key, { capability: descriptor.capability, input: Object.fromEntries(input), ...(descriptor.optional === true ? { optional: true as const } : {}) }];
  });
}

function routeEntry(route: ScannedRoute, readModule: ReadRouteModule): RouteEntry {
  // Layouts give their meta to every route under them. An inner layout, and
  // then the page, overrides an outer one key by key. An overridden key keeps
  // its place, because Go runs middlewares in the order of these keys. Each
  // layout's data keeps keys of its own, as `$layout[i].key`.
  const meta = new Map<string, JsonValue>();
  const data: [string, DataDescriptor][] = [];
  route.layouts.forEach((layout, i) => {
    const own = routeOf(layout, readModule(layout));
    readMeta(layout, own.meta, meta);
    data.push(...readData(layout, own.data, route.params, `$layout[${i}].`));
  });
  // The server never loads a page.client module, so it adds no meta or data.
  const page = route.clientOnly === true ? {} : routeOf(route.module, readModule(route.module));
  readMeta(route.module, page.meta, meta);
  data.push(...readData(route.module, page.data, route.params));
  return {
    id: route.id,
    path: route.path,
    params: route.params,
    ...(route.optionalSplat === true ? { optionalSplat: true as const } : {}),
    module: route.module,
    layouts: route.layouts,
    meta: Object.fromEntries(meta),
    data: Object.fromEntries(data),
  };
}

/**
 * Builds routes.json from scanned routes. `readModule` gives each page's and
 * layout's exports, whose `route.meta` and `route.data` it reads. A layout's data goes in the data of
 * every route under it, as `$layout[i].key`. Without it every route has empty `meta`
 * and `data`. Throws if an export holds something routes.json can't carry,
 * such as a function, or a `param()` the route doesn't have.
 */
export function buildRouteManifest(scanned: ScannedRoutes, readModule: ReadRouteModule = () => undefined): RouteManifest {
  return { version: 1, routes: scanned.routes.map((route) => routeEntry(route, readModule)) };
}

/** routes.json as written to disk: two-space indent and a final newline. */
export function serializeRouteManifest(manifest: RouteManifest): string {
  return `${JSON.stringify(manifest, undefined, 2)}\n`;
}
