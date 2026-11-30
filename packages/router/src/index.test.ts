import { readFileSync } from "node:fs";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  cap,
  defineData,
  defineMeta,
  param,
  type DataDescriptor,
  type DataStreamFrame,
  type JsonValue,
  type ParamRef,
  type RouteEntry,
  type RouteManifest,
} from "./index.js";

const contract = (file: string): string => readFileSync(new URL(`../../../contract/${file}`, import.meta.url), "utf8");

// Each schema is typed as the contract type, so a schema that drifts from the
// type fails to compile, and a fixture that drifts from the schema fails here.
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
const manifest: v.GenericSchema<RouteManifest> = v.strictObject({ version: v.literal(1), routes: v.array(routeEntry) });
const frame: v.GenericSchema<DataStreamFrame> = v.variant("type", [
  v.strictObject({ type: v.literal("match"), buildId: v.string(), route: v.string(), params: v.record(v.string(), v.string()) }),
  v.variant("ok", [
    v.strictObject({ type: v.literal("data"), key: v.string(), ok: v.literal(true), data: json }),
    v.strictObject({ type: v.literal("data"), key: v.string(), ok: v.literal(false), error: v.strictObject({ message: v.string() }) }),
  ]),
  v.strictObject({ type: v.literal("done") }),
]);

describe("contract/routes.json", () => {
  const routes = v.parse(manifest, JSON.parse(contract("routes.json"))).routes;

  it("has unique route ids", () => {
    const ids = routes.map((route) => route.id);
    expect(ids).toEqual(["index", "machines-detail"]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("names every path param, in order", () => {
    for (const route of routes) {
      const inPath = [...route.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
      expect(route.params).toEqual(inPath);
    }
  });

  it("binds only params the route has", () => {
    for (const route of routes) {
      const bound = Object.values(route.data)
        .flatMap(({ input }) => Object.values(input))
        .filter((value) => v.is(paramRef, value))
        .map((value) => value.$param);
      expect(route.params).toEqual(expect.arrayContaining(bound));
    }
  });

  it("matches what cap and param declare", () => {
    const route = routes.find((entry) => entry.id === "machines-detail");
    const data = defineData({ summary: cap("machine.get", { id: param("id") }) });
    expect(route?.data).toEqual(data);
  });
});

describe("contract/data-stream.ndjson", () => {
  const frames = contract("data-stream.ndjson")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => v.parse(frame, JSON.parse(line)));

  it("opens with match and closes with done", () => {
    expect(frames.map((entry) => entry.type)).toEqual(["match", "data", "done"]);
  });

  it("matches a route in routes.json", () => {
    const routes = v.parse(manifest, JSON.parse(contract("routes.json"))).routes;
    const [first] = frames;
    expect(first?.type === "match" && routes.some((route) => route.id === first.route)).toBe(true);
  });

  it("carries the loaded value", () => {
    const summary = frames[1];
    const expected: Machine = { id: "m1", hostname: "m1.lab.internal" };
    expect(summary).toEqual({ type: "data", key: "summary", ok: true, data: expected });
  });
});

describe("authoring helpers", () => {
  it("defineMeta and defineData return their argument", () => {
    const meta = { auth: { session: "required" } } as const;
    expect(defineMeta(meta)).toBe(meta);
    const data = { list: cap("machine.list", { limit: 10 }) };
    expect(defineData(data)).toBe(data);
  });

  it("cap and param build the descriptor routes.json holds", () => {
    expect(cap("machine.get", { id: param("id") })).toEqual({ capability: "machine.get", input: { id: { $param: "id" } } });
    expect(cap("machine.get", { id: "m1" })).toEqual({ capability: "machine.get", input: { id: "m1" } });
  });
});
