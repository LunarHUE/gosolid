import { readFileSync } from "node:fs";
import {
  param,
  type DataDescriptor,
  type JsonValue,
  type ParamRef,
  type RouteEntry,
  type RouteManifest,
} from "@lunarhue/solidgo";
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
const descriptor: v.GenericSchema<DataDescriptor> = v.strictObject({
  capability: v.string(),
  input: v.record(v.string(), v.union([paramRef, json])),
});
const routeEntry: v.GenericSchema<RouteEntry> = v.strictObject({
  id: v.string(),
  path: v.pipe(v.string(), v.startsWith("/")),
  params: v.array(v.string()),
  module: v.string(),
  layouts: v.array(v.string()),
  meta: v.record(v.string(), json),
  data: v.record(v.string(), descriptor),
});
const manifestSchema: v.GenericSchema<RouteManifest> = v.strictObject({ version: v.literal(1), routes: v.array(routeEntry) });

const contract: unknown = JSON.parse(readFileSync(new URL("../../../contract/routes.json", import.meta.url), "utf8"));

const modules = (entries: Readonly<Record<string, RouteModuleExports>>) => (module: string) => entries[module];

const appFiles = ["page.tsx", "layout.tsx", "(authed)/layout.tsx", "(authed)/machines/[id]/page.tsx"];
const appModules = modules({
  "src/routes/(authed)/layout.tsx": { meta: { auth: { session: "required" } } },
  "src/routes/(authed)/machines/[id]/page.tsx": { data: { summary: { capability: "machine.get", input: { id: param("id") } } } },
});

const withoutIds = (m: RouteManifest) => m.routes.map((route) => ({ ...route, id: "" }));

const build = (files: string[], exports: RouteModuleExports, module = "src/routes/page.tsx") =>
  buildRouteManifest(routesFromFiles(files, "src/routes"), modules({ [module]: exports }));

describe("buildRouteManifest", () => {
  it("emits the contract's routes.json, ids aside", () => {
    const manifest = buildRouteManifest(routesFromFiles(appFiles, "src/routes"), appModules);
    const fixture = v.parse(manifestSchema, contract);
    expect(withoutIds(manifest)).toEqual(withoutIds(fixture));
    expect(manifest.routes.map((route) => route.id)).toEqual(["/", "/machines/[id]"]);
  });

  it("passes the contract schema", () => {
    const files = [...appFiles, "not-found.tsx", "docs/[...path]/page.tsx", "(auth)/login/page.tsx"];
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

  it("takes data from the page only", () => {
    const scanned = routesFromFiles(["layout.tsx", "page.tsx"], "src/routes");
    const manifest = buildRouteManifest(
      scanned,
      modules({
        "src/routes/layout.tsx": { data: { viewer: { capability: "viewer.get", input: {} } } },
        "src/routes/page.tsx": { data: { fleet: { capability: "fleet.list", input: { limit: 20, tags: ["a"], nested: { x: null } } } } },
      }),
    );
    expect(manifest.routes[0]?.data).toEqual({
      fleet: { capability: "fleet.list", input: { limit: 20, tags: ["a"], nested: { x: null } } },
    });
  });

  it("takes meta from the layouts alone for a page.client route, and never reads the page", () => {
    const scanned = routesFromFiles(["(authed)/layout.tsx", "(authed)/terminal/page.client.tsx"], "src/routes");
    const read: string[] = [];
    const manifest = buildRouteManifest(scanned, (module) => {
      read.push(module);
      return module.endsWith("layout.tsx") ? { meta: { auth: { session: "required" } } } : { meta: { auth: "nope" }, data: { x: 1 } };
    });
    expect(read).toEqual(["src/routes/(authed)/layout.tsx"]);
    expect(manifest.routes[0]).toMatchObject({ id: "/terminal", meta: { auth: { session: "required" } }, data: {} });
  });

  it("writes the same bytes for the same routes", () => {
    const one = serializeRouteManifest(buildRouteManifest(routesFromFiles(appFiles, "src/routes"), appModules));
    const two = serializeRouteManifest(buildRouteManifest(routesFromFiles(["(authed)/machines/[id]/page.tsx", "(authed)/layout.tsx", "layout.tsx", "page.tsx"], "src/routes"), appModules));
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
  it("refuses a $param the route doesn't have", () => {
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get", input: { id: { $param: "id" } } } } })).toThrow(
      'src/routes/page.tsx: data.x.input.id refers to the param "id", but the route has no params.',
    );
    expect(() =>
      build(["[org]/page.tsx"], { data: { x: { capability: "x.get", input: { id: { $param: "id" } } } } }, "src/routes/[org]/page.tsx"),
    ).toThrow("but the route has the params org.");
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
    expect(() => build(["page.tsx"], { meta: [] })).toThrow("export meta must be a plain object");
    expect(() => build(["page.tsx"], { data: "x" })).toThrow("export data must be a plain object");
    expect(() => build(["page.tsx"], { data: { x: { capability: "x.get" } } })).toThrow("data.x must be { capability, input }");
    expect(() => build(["page.tsx"], { data: { "": { capability: "x.get", input: {} } } })).toThrow("data has an empty key");
  });
});
