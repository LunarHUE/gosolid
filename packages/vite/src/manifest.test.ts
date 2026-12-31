import { readFileSync } from "node:fs";
import {
  cap,
  param,
  query,
  type DataDescriptor,
  type JsonValue,
  type ParamRef,
  type RouteEntry,
  type RouteManifest,
  type QueryRef,
} from "@lunarhue/gosolid";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { buildRouteManifest, serializeRouteManifest, type RouteModuleExports } from "./manifest.js";
import { routesFromFiles } from "./routes.js";

// The same schemas the router checks contract/routes.json with, typed as the
// router's contract types, so the plugin's output and the contract can't drift.
const json: v.GenericSchema<JsonValue> = v.lazy(() =>
  v.union([v.string(), v.number(), v.boolean(), v.null(), v.array(json), v.record(v.string(), json)]),
);
const paramRef: v.GenericSchema<ParamRef> = v.strictObject({ $param: v.string() });
const searchRef: v.GenericSchema<QueryRef> = v.strictObject({ $search: v.pipe(v.string(), v.nonEmpty()) });
const dataKey = v.pipe(
  v.string(),
  v.nonEmpty(),
  v.check((key) => !key.startsWith("$") || /^\$layout\[(?:0|[1-9]\d*)\]\../s.test(key)),
);
const descriptor: v.GenericSchema<DataDescriptor> = v.strictObject({
  capability: v.string(),
  input: v.record(v.string(), v.union([paramRef, searchRef, json])),
  optional: v.exactOptional(v.literal(true)),
});
const routeEntry: v.GenericSchema<RouteEntry> = v.strictObject({
  id: v.string(),
  path: v.pipe(v.string(), v.startsWith("/")),
  params: v.array(v.string()),
  optionalSplat: v.exactOptional(v.literal(true)),
  module: v.string(),
  layouts: v.array(v.string()),
  meta: v.record(v.string(), json),
  data: v.record(dataKey, descriptor),
});
const manifestSchema: v.GenericSchema<RouteManifest> = v.strictObject({ version: v.literal(1), routes: v.array(routeEntry) });

const contract: unknown = JSON.parse(readFileSync(new URL("../../../contract/routes.json", import.meta.url), "utf8"));

// Each entry is a module's `route`, as defineRoute returns it.
type Route = { readonly meta?: unknown; readonly data?: unknown };
const modules =
  (entries: Readonly<Record<string, Route>>) =>
  (module: string): RouteModuleExports | undefined => {
    const route = entries[module];
    return route === undefined ? undefined : { route };
  };

const appFiles = ["page.tsx", "layout.tsx", "docs/[[...slug]]/page.tsx", "(authed)/layout.tsx", "(authed)/machines/[id]/page.tsx", "(authed)/orgs/layout.tsx", "(authed)/orgs/page.tsx", "not-found.tsx"];
const appModules = modules({
  "src/routes/docs/[[...slug]]/page.tsx": { data: { page: { capability: "docs.page", input: { slug: param("slug") } } } },
  "src/routes/(authed)/layout.tsx": { meta: { auth: { session: "required" } } },
  "src/routes/(authed)/machines/[id]/page.tsx": { data: { summary: { capability: "machine.get", input: { id: param("id") } } } },
  "src/routes/(authed)/orgs/layout.tsx": { data: { orgs: { capability: "org.list", input: {} } } },
  "src/routes/(authed)/orgs/page.tsx": { data: { members: { capability: "org.members", input: { page: query("page") }, optional: true } } },
  "src/routes/not-found.tsx": { data: { popular: { capability: "docs.popular", input: {} } } },
});

const withoutIds = (m: RouteManifest) => m.routes.map((route) => ({ ...route, id: "" }));

const build = (files: string[], route: Route, module = "src/routes/page.tsx") =>
  buildRouteManifest(routesFromFiles(files, "src/routes"), modules({ [module]: route }));

describe("buildRouteManifest", () => {
  it("leaves a read adapter out", () => {
    // This package registers no capabilities, so cap() takes no name here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const declare = cap as (name: string, input: unknown, adapter: () => unknown) => DataDescriptor;
    const machine = declare("graphql", { query: "{ total }" }, () => ({ total: () => 1 }));
    const manifest = build(["page.tsx"], { data: { machine } });
    expect(manifest.routes[0]?.data).toStrictEqual({ machine: { capability: "graphql", input: { query: "{ total }" } } });
    expect(JSON.parse(serializeRouteManifest(manifest))).toStrictEqual(manifest);
  });

  it("writes an empty input for a cap() call without one", () => {
    // This package registers no capabilities, so cap() takes no name here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const declare = cap as (name: string, input?: undefined, adapter?: () => unknown) => DataDescriptor;
    const data = { left: declare("site.info"), undef: declare("site.info", undefined), adapted: declare("site.info", undefined, () => 1) };
    const site = { capability: "site.info", input: {} };
    expect(build(["page.tsx"], { data }).routes[0]?.data).toStrictEqual({ left: site, undef: site, adapted: site });
  });

  it("emits the contract's routes.json, ids aside", () => {
    const manifest = buildRouteManifest(routesFromFiles(appFiles, "src/routes"), appModules);
    const fixture = v.parse(manifestSchema, contract);
    expect(withoutIds(manifest)).toEqual(withoutIds(fixture));
    expect(manifest.routes.map((route) => route.id)).toEqual(["/", "/docs/[[...slug]]", "/machines/[id]", "/orgs", "not-found"]);
  });

  it("passes the contract schema", () => {
    const files = [...appFiles, "wiki/[...path]/page.tsx", "(auth)/login/page.tsx"];
    const manifest = buildRouteManifest(routesFromFiles(files, "src/routes"), appModules);
    expect(v.parse(manifestSchema, JSON.parse(serializeRouteManifest(manifest)))).toEqual(manifest);
  });

  it("gives every route empty meta and data without modules", () => {
    const manifest = buildRouteManifest(routesFromFiles(["page.tsx", "not-found.tsx"], "src/routes"));
    expect(manifest).toEqual({
      version: 1,
      routes: [
        { id: "/", path: "/", params: [], module: "src/routes/page.tsx", layouts: [], meta: {}, data: {} },
        { id: "not-found", path: "/_not-found", params: [], module: "src/routes/not-found.tsx", layouts: [], meta: {}, data: {} },
      ],
    });
  });

  it("merges meta from the outer layout in, page last", () => {
    const scanned = routesFromFiles(["layout.tsx", "(authed)/layout.tsx", "(authed)/admin/page.tsx"], "src/routes");
    const manifest = buildRouteManifest(
      scanned,
      modules({
        "src/routes/layout.tsx": { meta: { flags: { beta: false }, auth: { session: "optional" } } },
        "src/routes/(authed)/layout.tsx": { meta: { auth: { session: "required" } } },
        "src/routes/(authed)/admin/page.tsx": { meta: { tenant: "acme", "fleet.role": ["admin"] } },
      }),
    );
    expect(manifest.routes[0]?.meta).toEqual({
      flags: { beta: false },
      auth: { session: "required" },
      tenant: "acme",
      "fleet.role": ["admin"],
    });
  });

  it("orders meta keys from the outer layout in, alphabetical within one level", () => {
    const scanned = routesFromFiles(["layout.tsx", "(authed)/layout.tsx", "(authed)/admin/page.tsx"], "src/routes");
    const manifest = buildRouteManifest(
      scanned,
      modules({
        "src/routes/layout.tsx": { meta: { zeta: 1, site: 1 } },
        "src/routes/(authed)/layout.tsx": { meta: { role: 1, mid: 1, Upper: 1 } },
        "src/routes/(authed)/admin/page.tsx": { meta: { zeta: 2, alpha: 1 } },
      }),
    );
    const parsed = v.parse(manifestSchema, JSON.parse(serializeRouteManifest(manifest)));
    expect(Object.entries(parsed.routes[0]?.meta ?? {})).toEqual([
      ["site", 1],
      ["zeta", 2],
      ["Upper", 1],
      ["mid", 1],
      ["role", 1],
      ["alpha", 1],
    ]);
  });

  it("gives each layout's data keys of its own, $layout[i].key", () => {
    const scanned = routesFromFiles(["layout.tsx", "[org]/layout.tsx", "[org]/page.tsx"], "src/routes");
    const manifest = buildRouteManifest(
      scanned,
      modules({
        "src/routes/layout.tsx": { data: { viewer: { capability: "viewer.get", input: {} } } },
        "src/routes/[org]/layout.tsx": { data: { viewer: { capability: "org.get", input: { id: param("org"), tab: query("tab") } } } },
        "src/routes/[org]/page.tsx": { data: { fleet: { capability: "fleet.list", input: { limit: 20, tags: ["a"], nested: { x: null } } } } },
      }),
    );
    expect(manifest.routes[0]?.data).toEqual({
      "$layout[0].viewer": { capability: "viewer.get", input: {} },
      "$layout[1].viewer": { capability: "org.get", input: { id: { $param: "org" }, tab: { $search: "tab" } } },
      fleet: { capability: "fleet.list", input: { limit: 20, tags: ["a"], nested: { x: null } } },
    });
    expect(v.parse(manifestSchema, manifest)).toEqual(manifest);
  });

  it("takes meta from the layouts alone for a page.client route, and never reads the page", () => {
    const scanned = routesFromFiles(["(authed)/layout.tsx", "(authed)/terminal/page.client.tsx"], "src/routes");
    const read: string[] = [];
    const manifest = buildRouteManifest(scanned, (module) => {
      read.push(module);
      return module.endsWith("layout.tsx") ? { route: { meta: { auth: { session: "required" } } } } : { route: { meta: { auth: "nope" }, data: { x: 1 } } };
    });
    expect(read).toEqual(["src/routes/(authed)/layout.tsx"]);
    expect(manifest.routes[0]).toMatchObject({ id: "/terminal", meta: { auth: { session: "required" } }, data: {} });
  });

  it("writes the same bytes for the same routes", () => {
    const one = serializeRouteManifest(buildRouteManifest(routesFromFiles(appFiles, "src/routes"), appModules));
    const two = serializeRouteManifest(buildRouteManifest(routesFromFiles(["(authed)/orgs/page.tsx", "(authed)/machines/[id]/page.tsx", "(authed)/layout.tsx", "layout.tsx", "docs/[[...slug]]/page.tsx", "(authed)/orgs/layout.tsx", "not-found.tsx", "page.tsx"], "src/routes"), appModules));
    expect(two).toBe(one);
    expect(one.endsWith("}\n")).toBe(true);
  });

  it("keeps __proto__ as a plain key", () => {
    const input: unknown = JSON.parse('{"__proto__": {"polluted": true}}');
    const manifest = buildRouteManifest(
      routesFromFiles(["page.tsx"], "src/routes"),
      modules({ "src/routes/page.tsx": { data: { x: { capability: "x.get", input } } } }),
    );
    expect(JSON.stringify(manifest.routes[0]?.data)).toBe('{"x":{"capability":"x.get","input":{"__proto__":{"polluted":true}}}}');
    expect(Object.getPrototypeOf(manifest.routes[0]?.data.x?.input)).toBe(Object.prototype);
  });
});

describe("buildRouteManifest errors", () => {
  it("refuses an optional other than true", () => {
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get", input: {}, optional: false } } })).toThrow(
      "gosolid[GS309]: src/routes/page.tsx: data.x: optional must be true or left out, as optional() sets it.",
    );
  });

  it("refuses a $param the route doesn't have", () => {
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get", input: { id: { $param: "id" } } } } })).toThrow(
      'src/routes/page.tsx: data.x.input.id refers to the param "id", but the route has no params.',
    );
    expect(() =>
      build(["[org]/page.tsx"], { data: { x: { capability: "x.get", input: { id: { $param: "id" } } } } }, "src/routes/[org]/page.tsx"),
    ).toThrow("but the route has the params org.");
  });

  it("refuses a layout $param the route doesn't have", () => {
    const scanned = routesFromFiles(["layout.tsx", "page.tsx"], "src/routes");
    const exports = { data: { org: { capability: "org.get", input: { id: { $param: "org" } } } } };
    expect(() => buildRouteManifest(scanned, modules({ "src/routes/layout.tsx": exports }))).toThrow(
      'src/routes/layout.tsx: data.org.input.id refers to the param "org", but the route has no params.',
    );
  });

  it("refuses reserved keys and empty search names", () => {
    expect(() => build(["page.tsx"], { data: { $x: { capability: "x.get", input: {} } } })).toThrow(
      'src/routes/page.tsx: data.$x: keys starting with "$" are reserved.',
    );
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get", input: { q: { $search: "" } } } } })).toThrow(
      "data.x.input.q reads a query param with an empty name",
    );
  });

  it("refuses a $param on the not-found route", () => {
    const exports = { data: { x: { capability: "x.get", input: { id: { $param: "path" } } } } };
    expect(() => build(["not-found.tsx"], exports, "src/routes/not-found.tsx")).toThrow("but the route has no params");
  });

  it("refuses values JSON can't hold", () => {
    expect(() => build(["page.tsx"], { meta: { auth: () => null } })).toThrow("src/routes/page.tsx: meta.auth is a function");
    expect(() => build(["page.tsx"], { meta: { auth: { n: Number.NaN } } })).toThrow("meta.auth.n is NaN");
    expect(() => build(["page.tsx"], { meta: { auth: [undefined] } })).toThrow("meta.auth[0] is undefined");
    expect(() => build(["page.tsx"], { meta: { auth: new Date(0) } })).toThrow("meta.auth is an object that isn't plain");
  });

  it("refuses bad middleware and capability names", () => {
    expect(() => build(["page.tsx"], { meta: { "1auth": true } })).toThrow('meta key "1auth" is not a valid middleware name');
    expect(() => build(["page.tsx"], { data: { x: { capability: "machine get", input: {} } } })).toThrow(
      '"machine get" is not a valid capability name',
    );
  });

  it("refuses malformed exports", () => {
    expect(() => build(["page.tsx"], { meta: [] })).toThrow("route.meta must be a plain object");
    expect(() => build(["page.tsx"], { data: "x" })).toThrow("route.data must be a plain object");
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get" } } })).toThrow("data.x must be { capability, input }");
    expect(() => build(["page.tsx"], { data: { "": { capability: "x.get", input: {} } } })).toThrow("data has an empty key");
  });

  it("refuses a route that isn't a plain object, and the old meta and data exports", () => {
    const scanned = routesFromFiles(["page.tsx"], "src/routes");
    expect(() => buildRouteManifest(scanned, () => ({ route: [] }))).toThrow("src/routes/page.tsx: export route must be a plain object");
    expect(() => buildRouteManifest(scanned, () => ({ meta: { auth: { session: "required" } } }))).toThrow(
      "src/routes/page.tsx: move export meta into export const route = defineRoute({ meta })",
    );
    expect(() => buildRouteManifest(scanned, () => ({ route: {}, data: {} }))).toThrow("move export data into");
  });
});
