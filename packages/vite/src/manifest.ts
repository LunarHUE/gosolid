import type { ScannedRoute, ScannedRoutes } from "./routes.js";

// These mirror the routes.json types in @lunarhue/solidgo, which a type test
// holds them to. The plugin keeps its own copy so it needs no runtime
// dependency on the router.

/** A JSON value. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Stands for a matched route param in a capability's input. */
export interface ParamRef {
  readonly $param: string;
}

/** One `data` entry of a route: which capability loads it, and with what input. */
export interface DataDescriptor {
  readonly capability: string;
  readonly input: { readonly [key: string]: JsonValue | ParamRef };
}

/** One route in routes.json. */
export interface RouteEntry {
  readonly id: string;
  readonly path: string;
  readonly params: readonly string[];
  readonly module: string;
  readonly layouts: readonly string[];
  readonly meta: { readonly [middleware: string]: JsonValue };
  readonly data: { readonly [key: string]: DataDescriptor };
}

/** The route table the Go server embeds. */
export interface RouteManifest {
  readonly version: 1;
  readonly routes: readonly RouteEntry[];
}

/** The `meta` and `data` exports of one route or layout module, as loaded. */
export interface RouteModuleExports {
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
 * JSON can't. With `params`, every `{ $param }` must name one of them.
 */
function toJson(value: unknown, where: string, params?: readonly string[]): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw new Error(`solidgo: ${where} is ${value}, which JSON can't hold.`);
  }
  if (Array.isArray(value)) return value.map((item: unknown, i) => toJson(item, `${where}[${i}]`, params));
  if (isRecord(value)) {
    const keys = Object.keys(value);
    const ref = value.$param;
    if (params !== undefined && keys.length === 1 && typeof ref === "string") {
      if (!params.includes(ref)) {
        const has = params.length === 0 ? "no params" : `the params ${params.join(", ")}`;
        throw new Error(`solidgo: ${where} refers to the param "${ref}", but the route has ${has}.`);
      }
      return { $param: ref };
    }
    // fromEntries defines keys as own properties, so "__proto__" stays a plain key.
    return Object.fromEntries(keys.map((key) => [key, toJson(value[key], `${where}.${key}`, params)]));
  }
  const kind = value === undefined ? "undefined" : typeof value === "object" ? "an object that isn't plain" : `a ${typeof value}`;
  throw new Error(`solidgo: ${where} is ${kind}, which JSON can't hold.`);
}

function readMeta(module: string, meta: unknown, into: Map<string, JsonValue>): void {
  if (meta === undefined) return;
  if (!isRecord(meta)) throw new Error(`solidgo: ${module}: export meta must be a plain object.`);
  for (const [name, rule] of Object.entries(meta)) {
    if (!validName.test(name)) throw new Error(`solidgo: ${module}: meta key "${name}" is not a valid middleware name.`);
    into.set(name, toJson(rule, `${module}: meta.${name}`));
  }
}

function readData(module: string, data: unknown, params: readonly string[]): Record<string, DataDescriptor> {
  if (data === undefined) return {};
  if (!isRecord(data)) throw new Error(`solidgo: ${module}: export data must be a plain object.`);
  const entries = Object.entries(data).map(([key, descriptor]): [string, DataDescriptor] => {
    const where = `${module}: data.${key}`;
    if (key === "") throw new Error(`solidgo: ${module}: data has an empty key.`);
    if (!isRecord(descriptor) || typeof descriptor.capability !== "string" || !isRecord(descriptor.input)) {
      throw new Error(`solidgo: ${where} must be { capability, input }, as cap() returns.`);
    }
    if (!validName.test(descriptor.capability)) {
      throw new Error(`solidgo: ${where}: "${descriptor.capability}" is not a valid capability name.`);
    }
    const input = Object.entries(descriptor.input).map(([field, value]) => [field, toJson(value, `${where}.input.${field}`, params)] as const);
    return [key, { capability: descriptor.capability, input: Object.fromEntries(input) }];
  });
  return Object.fromEntries(entries);
}

function routeEntry(route: ScannedRoute, readModule: ReadRouteModule): RouteEntry {
  // Layouts give their meta to every route under them. An inner layout, and
  // then the page, overrides an outer one key by key.
  const meta = new Map<string, JsonValue>();
  for (const layout of route.layouts) readMeta(layout, readModule(layout)?.meta, meta);
  // The server never loads a page.client module, so it adds no meta or data.
  const page = route.clientOnly === true ? undefined : readModule(route.module);
  readMeta(route.module, page?.meta, meta);
  return {
    id: route.id,
    path: route.path,
    params: route.params,
    module: route.module,
    layouts: route.layouts,
    meta: Object.fromEntries(meta),
    data: readData(route.module, page?.data, route.params),
  };
}

/**
 * Builds routes.json from scanned routes. `readModule` gives each page's and
 * layout's `meta` and `data` exports. Without it every route has empty `meta`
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
