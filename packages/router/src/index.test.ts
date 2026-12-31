import { readdirSync, readFileSync } from "node:fs";
import * as v from "valibot";
import { describe, expect, expectTypeOf, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  cap,
  defineRoute,
  optional,
  param,
  query,
  type DataDescriptor,
  type DataErrorCode,
  type DataStreamFrame,
  type JsonValue,
  type ParamRef,
  type RouteEntry,
  type RouteManifest,
  type QueryRef,
} from "./index.js";
import { READ_ADAPTER } from "./internal.js";

const contractDir = new URL("../../../contract/", import.meta.url);
const contract = (file: string): string => readFileSync(new URL(file, contractDir), "utf8");

// Each schema is typed as the contract type, so a schema that drifts from the
// type fails to compile, and a fixture that drifts from the schema fails here.
const json: v.GenericSchema<JsonValue> = v.lazy(() =>
  v.union([v.string(), v.number(), v.boolean(), v.null(), v.array(json), v.record(v.string(), json)]),
);
const paramRef: v.GenericSchema<ParamRef> = v.strictObject({ $param: v.string() });
const searchRef: v.GenericSchema<QueryRef> = v.strictObject({ $search: v.pipe(v.string(), v.nonEmpty()) });
// A layout's keys are $layout[i].key; other $ keys are reserved.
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
const manifest: v.GenericSchema<RouteManifest> = v.strictObject({ version: v.literal(1), routes: v.array(routeEntry) });
const errorCodes = ["not_found", "loader_failed", "timeout", "forbidden", "bad_path"] as const satisfies readonly DataErrorCode[];
expectTypeOf<(typeof errorCodes)[number]>().toEqualTypeOf<DataErrorCode>();
// A path on the same origin: one leading slash, no control characters.
const sameOriginPath = v.regex(/^\/(?![/\\])\P{Cc}*$/u, "not a same-origin path");
const frame: v.GenericSchema<DataStreamFrame> = v.variant("type", [
  v.strictObject({ type: v.literal("match"), buildId: v.string(), route: v.string(), params: v.record(v.string(), v.string()) }),
  v.strictObject({
    type: v.literal("context"),
    // v.record alone takes an array.
    context: v.pipe(
      v.custom<{ readonly [name: string]: JsonValue }>((value) => typeof value === "object" && value !== null && !Array.isArray(value), "context is not an object"),
      v.record(v.string(), json),
    ),
  }),
  v.variant("ok", [
    v.strictObject({ type: v.literal("data"), key: v.string(), ok: v.literal(true), data: json }),
    v.strictObject({
      type: v.literal("data"),
      key: v.string(),
      ok: v.literal(false),
      error: v.strictObject({ code: v.picklist(errorCodes), message: v.exactOptional(v.string()) }),
    }),
  ]),
  v.strictObject({ type: v.literal("done") }),
  v.strictObject({ type: v.literal("redirect"), location: v.pipe(v.string(), sameOriginPath) }),
  v.strictObject({ type: v.literal("status"), status: v.pipe(v.number(), v.integer(), v.minValue(400), v.maxValue(599)) }),
]);

const parseStream = (text: string): DataStreamFrame[] =>
  text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => v.parse(frame, JSON.parse(line)));

// The same order rules as ParseDataStream and CheckStream in Go: either a
// single redirect or status frame, or match, an optional context frame, one
// data frame per route key and done. The not-found page's keys may follow a
// required key that found nothing, whose frame the page's own context frame may
// come right before. A loader's redirect may end the stream before every key is
// in, and so may a redirect or status right after that second context frame.
const sameSet = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === new Set(a).size && a.length === b.length && a.every((item) => b.includes(item));

const stops = (entry: DataStreamFrame | undefined): boolean => entry?.type === "redirect" || entry?.type === "status";
const nothing = (entry: DataStreamFrame | undefined): boolean => entry?.type === "data" && !entry.ok && entry.error.code === "not_found";

function checkStream(frames: readonly DataStreamFrame[], routes: readonly RouteEntry[]): void {
  const [first, ...rest] = frames;
  if ((first?.type === "redirect" || first?.type === "status") && rest.length === 0) return;
  if (first?.type !== "match") {
    throw new Error("stream does not start with match");
  }
  const route = routes.find((entry) => entry.id === first.route);
  if (route === undefined) {
    throw new Error(`unknown route ${first.route}`);
  }
  if (!sameSet(Object.keys(first.params), route.params)) {
    throw new Error(`params ${JSON.stringify(first.params)} do not fill ${route.params.join(", ")}`);
  }
  const last = rest.at(-1);
  const all = rest[0]?.type === "context" ? rest.slice(1, -1) : rest.slice(0, -1);
  // A context frame past the first place is the not-found page's.
  const late = all.findIndex((entry, i) => entry.type === "context" && (nothing(all[i + 1]) || (i === all.length - 1 && stops(last))));
  if (last?.type === "status" && (late === -1 || late !== all.length - 1)) {
    throw new Error("status frame must be the only frame, or follow the not-found page's context");
  }
  if (last?.type !== "done" && last?.type !== "redirect" && last?.type !== "status") {
    throw new Error("stream does not end with done, redirect or status");
  }
  const body = all.filter((_, i) => i !== late);
  const keys = body.map((entry) => (entry.type === "data" ? entry.key : `<${entry.type}>`));
  const missing = body.some((entry) => entry.type === "data" && !entry.ok && entry.error.code === "not_found" && route.data[entry.key]?.optional !== true);
  const extra = missing ? Object.keys(routes.find((entry) => entry.id === "not-found")?.data ?? {}).map((key) => `$not-found.${key}`) : [];
  const loaded = keys.filter((key) => !extra.includes(key));
  if (last.type !== "done" ? !sameSet(loaded, Object.keys(route.data).filter((key) => loaded.includes(key))) : !sameSet(loaded, Object.keys(route.data))) {
    throw new Error(`data keys ${keys.join(", ")} do not match route ${route.id}`);
  }
}

const streamFiles = readdirSync(contractDir).filter((file) => file.endsWith(".ndjson"));
const routesFixture = (): readonly RouteEntry[] => v.parse(manifest, JSON.parse(contract("routes.json"))).routes;

describe("contract/*.ndjson", () => {
  it.each(streamFiles)("%s parses and follows the stream rules", (file) => {
    expect(() => {
      checkStream(parseStream(contract(file)), routesFixture());
    }).not.toThrow();
  });

  it.each([
    ["no done", ["match", "summary"], "does not end with done"],
    ["data before a status", ["match", "summary", "status"], "must be the only frame"],
    ["a repeated key before a redirect", ["match", "summary", "summary", "redirect"], "do not match route"],
    ["not-found data without a missing key", ["match", "summary", "popular", "done"], "do not match route"],
    ["a redirect then done", ["redirect", "done"], "does not start with match"],
    ["redirect then done", ["match", "redirect", "done"], "do not match route"],
    ["a repeated key", ["match", "summary", "summary", "done"], "do not match route"],
    ["a missing key", ["match", "done"], "do not match route"],
    ["context after data", ["match", "summary", "context", "done"], "do not match route"],
    ["two context frames", ["match", "context", "context", "summary", "done"], "do not match route"],
    ["context before a status", ["match", "context", "status"], "must be the only frame"],
  ])("rejects a stream with %s", (_name, lines, message) => {
    const sample: { [line: string]: DataStreamFrame } = {
      match: { type: "match", buildId: "dev", route: "machines-detail", params: { id: "m1" } },
      context: { type: "context", context: { auth: { viewer: null } } },
      summary: { type: "data", key: "summary", ok: true, data: null },
      popular: { type: "data", key: "$not-found.popular", ok: true, data: null },
      redirect: { type: "redirect", location: "/auth/login" },
      status: { type: "status", status: 403 },
      done: { type: "done" },
    };
    expect(() => {
      checkStream(
        lines.flatMap((line) => sample[line] ?? []),
        routesFixture(),
      );
    }).toThrow(message);
  });

  it("shows every frame type between them", () => {
    const types = new Set(streamFiles.flatMap((file) => parseStream(contract(file)).map((entry) => entry.type)));
    expect(types).toEqual(new Set(["match", "context", "data", "done", "redirect", "status"]));
  });
});

describe("contract/data-stream.ndjson", () => {
  const frames = parseStream(contract("data-stream.ndjson"));

  it("opens with match and closes with done", () => {
    expect(frames.map((entry) => entry.type)).toEqual(["match", "data", "done"]);
  });

  it("carries the loaded value", () => {
    const summary = frames[1];
    const expected: Machine = { id: "m1", hostname: "m1.lab.internal" };
    expect(summary).toEqual({ type: "data", key: "summary", ok: true, data: expected });
  });
});

describe("contract/data-stream-context.ndjson", () => {
  it("sends the middleware context after match and before any data", () => {
    const frames = parseStream(contract("data-stream-context.ndjson"));
    expect(frames.map((entry) => entry.type)).toEqual(["match", "context", "data", "done"]);
    expect(frames[1]).toEqual({ type: "context", context: { auth: { viewer: { id: "u1", name: "Ada" } } } });
  });
});

describe("contract/data-stream-not-found-context.ndjson", () => {
  it("sends the not-found page's context right before the key that found nothing", () => {
    const frames = parseStream(contract("data-stream-not-found-context.ndjson"));
    expect(frames.map((entry) => entry.type)).toEqual(["match", "context", "context", "data", "data", "done"]);
    expect(frames[2]).toEqual({ type: "context", context: { auth: { viewer: { id: "u1", name: "Ada" } }, flags: { beta: true } } });
  });
});

describe("contract/data-stream-error.ndjson", () => {
  it("carries a safe error code", () => {
    const [, summary] = parseStream(contract("data-stream-error.ndjson"));
    expect(summary).toEqual({ type: "data", key: "summary", ok: false, error: { code: "not_found", message: "Machine not found" } });
  });
});

describe("contract/data-stream-redirect.ndjson and data-stream-status.ndjson", () => {
  it("end with the middleware's decision", () => {
    expect(parseStream(contract("data-stream-redirect.ndjson")).at(-1)).toEqual({
      type: "redirect",
      location: "/auth/login?next=/machines/m1",
    });
    expect(parseStream(contract("data-stream-status.ndjson")).at(-1)).toEqual({ type: "status", status: 403 });
  });
});

describe("contract/error-codes.json", () => {
  it("lists the same codes as DataErrorCode", () => {
    expect(JSON.parse(contract("error-codes.json"))).toEqual(errorCodes);
  });
});

describe("frame schema", () => {
  it.each([
    ["error without code", { type: "data", key: "a", ok: false, error: { message: "x" } }],
    ["unknown error code", { type: "data", key: "a", ok: false, error: { code: "EOF" } }],
    ["error with extra field", { type: "data", key: "a", ok: false, error: { code: "timeout", stack: "x" } }],
    ["absolute redirect", { type: "redirect", location: "https://evil.com/" }],
    ["scheme-relative redirect", { type: "redirect", location: "//evil.com/" }],
    ["backslash redirect", { type: "redirect", location: "/\\evil.com/" }],
    ["relative redirect", { type: "redirect", location: "login" }],
    ["redirect with CRLF", { type: "redirect", location: "/a\r\nSet-Cookie: x" }],
    ["redirect with a C1 control", { type: "redirect", location: "/a\u0085" }],
    ["redirect with status", { type: "redirect", location: "/a", status: 302 }],
    ["status 200", { type: "status", status: 200 }],
    ["status 302", { type: "status", status: 302 }],
    ["status 600", { type: "status", status: 600 }],
    ["fractional status", { type: "status", status: 403.5 }],
    ["status as string", { type: "status", status: "403" }],
    ["unknown type", { type: "bogus" }],
    ["done with an unknown field", { type: "done", extra: 1 }],
    ["match without params", { type: "match", buildId: "b", route: "r" }],
    ["match with a non-string param", { type: "match", buildId: "b", route: "r", params: { id: 1 } }],
    ["data without data", { type: "data", key: "k", ok: true }],
    ["data with an unknown field", { type: "data", key: "k", ok: true, data: 1, extra: 1 }],
    ["context without context", { type: "context" }],
    ["context as array", { type: "context", context: [1] }],
    ["context as null", { type: "context", context: null }],
    ["context with key", { type: "context", context: {}, key: "a" }],
  ])("rejects %s", (_name, input) => {
    expect(v.is(frame, input)).toBe(false);
  });
});

const read = (): string => "read";

describe("authoring helpers", () => {
  it("defineRoute returns its argument", () => {
    const route = { meta: { auth: { session: "required" } }, data: { list: cap("machine.list", { limit: 10 }) }, head: { title: "Machines" } } as const;
    expect(defineRoute(route)).toBe(route);
  });

  it("cap and param build the descriptor routes.json holds", () => {
    expect(cap("machine.get", { id: param("id") })).toEqual({ capability: "machine.get", input: { id: { $param: "id" } } });
    expect(cap("machine.get", { id: "m1" })).toEqual({ capability: "machine.get", input: { id: "m1" } });
  });

  it("cap sends {} when the capability takes no input", () => {
    for (const ref of [cap("site.info"), cap("site.info", undefined), cap("site.info", {}), cap("site.info", undefined, read)]) {
      expect(JSON.parse(JSON.stringify(ref))).toEqual({ capability: "site.info", input: {} });
    }
    expect(cap("site.info", undefined, read)[READ_ADAPTER]).toBe(read);
  });

  it("optional marks the descriptor and keeps the rest of it", () => {
    expect(optional(cap("machine.get", { id: param("id") }))).toEqual({ capability: "machine.get", input: { id: { $param: "id" } }, optional: true });
    const typed = Object.assign(cap("machine.get", { id: "m1" }), { document: "query" });
    expect(optional(typed).document).toBe("query");
    expect(typed).not.toHaveProperty("optional");
  });

  it("query builds a $search ref", () => {
    expect(cap("machine.search", { q: query("q"), limit: 5 })).toEqual({ capability: "machine.search", input: { q: { $search: "q" }, limit: 5 } });
  });

  it("reserves $ data keys but layout keys", () => {
    expect(v.is(dataKey, "$layout[0].orgs")).toBe(true);
    expect(v.is(dataKey, "$layout[12].a")).toBe(true);
    for (const key of ["", "$orgs", "$layout[01].a", "$layout[0].", "$layout[x].a"]) expect(v.is(dataKey, key)).toBe(false);
  });
});

describe("entries", () => {
  it("keeps history and scroll in @lunarhue/gosolid/router, out of the root", async () => {
    const root = await import("./index.js");
    const router = await import("./router.js");
    for (const name of ["createBrowserHistory", "createMemoryHistory", "createScrollManager"]) {
      expect(root).not.toHaveProperty(name);
      expect(router).toHaveProperty(name);
    }
  });
});
