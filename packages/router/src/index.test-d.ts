import * as v from "valibot";
import { describe, expectTypeOf, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  cap,
  defineData,
  defineMeta,
  param,
  search,
  type CapabilityRef,
  type DataError,
  type DataErrorCode,
  type DataRead,
  type DataStreamFrame,
  type DataStatus,
  type InferData,
  type InferSearch,
  type JsonValue,
  type ParamRef,
  type SearchRef,
  type StandardSchemaV1,
} from "./index.js";

describe("cap", () => {
  it("takes a registered capability's input, with params for string fields", () => {
    expectTypeOf(cap("machine.get", { id: param("id") })).toEqualTypeOf<CapabilityRef<"machine.get">>();
    expectTypeOf(param("id")).toEqualTypeOf<ParamRef<"id">>();
    // @ts-expect-error not a registered capability
    cap("machine.delete", { id: "m1" });
    // @ts-expect-error id is a string
    cap("machine.get", { id: 1 });
    // @ts-expect-error limit is a number, so a param can't fill it
    cap("machine.list", { limit: param("limit") });
  });

  it("takes search params for string fields, optional ones included", () => {
    expectTypeOf(search("page")).toEqualTypeOf<SearchRef<"page">>();
    expectTypeOf(cap("machine.search", { q: search("q"), page: search("page"), limit: 20 })).toEqualTypeOf<
      CapabilityRef<"machine.search">
    >();
    cap("machine.search", { q: param("q"), limit: 20 });
    cap("machine.get", { id: search("id") });
    // @ts-expect-error limit is a number, so a search param can't fill it
    cap("machine.search", { q: "x", limit: search("limit") });
  });
});

describe("defineMeta", () => {
  it("checks middleware rules and AppMeta", () => {
    expectTypeOf(defineMeta({ auth: { session: "required" }, peek: { surface: "peek" } })).toEqualTypeOf<{
      readonly auth: { readonly session: "required" };
      readonly peek: { readonly surface: "peek" };
    }>();
    // @ts-expect-error not a session rule
    defineMeta({ auth: { session: "sometimes" } });
    // @ts-expect-error not a surface
    defineMeta({ peek: { surface: "modal" } });
  });
});

describe("InferData and InferSearch", () => {
  const page = {
    data: defineData({ summary: cap("machine.get", { id: param("id") }), list: cap("machine.list", { limit: 5 }) }),
    search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
  };

  it("types each data key as a read of its capability's output", () => {
    expectTypeOf<InferData<typeof page>["summary"]>().toEqualTypeOf<DataRead<Machine>>();
    expectTypeOf<InferData<typeof page>["list"]>().toEqualTypeOf<DataRead<readonly Machine[]>>();
    expectTypeOf<ReturnType<DataRead<Machine>["data"]>>().toEqualTypeOf<Machine | undefined>();
    expectTypeOf<ReturnType<DataRead<Machine>["status"]>>().toEqualTypeOf<DataStatus>();
  });

  it("types search as the schema's output", () => {
    expectTypeOf<InferSearch<typeof page>>().toEqualTypeOf<{ tab: "overview" | "logs" }>();
  });

  it("takes any Standard Schema, not only Valibot", () => {
    interface Pager {
      readonly page: number;
    }
    expectTypeOf<InferSearch<{ search: StandardSchemaV1<{ page?: string }, Pager> }>>().toEqualTypeOf<Pager>();
    expectTypeOf<InferSearch<{ search: { parse: () => Pager } }>>().toEqualTypeOf<{ readonly [key: string]: never }>();
  });
});

describe("DataStreamFrame", () => {
  it("has the six frame types", () => {
    expectTypeOf<DataStreamFrame["type"]>().toEqualTypeOf<"match" | "context" | "data" | "done" | "redirect" | "status">();
  });

  it("narrows to each frame's fields", () => {
    expectTypeOf<Extract<DataStreamFrame, { type: "context" }>>().toEqualTypeOf<{
      readonly type: "context";
      readonly context: { readonly [name: string]: JsonValue };
    }>();
    expectTypeOf<Extract<DataStreamFrame, { type: "redirect" }>>().toEqualTypeOf<{ readonly type: "redirect"; readonly location: string }>();
    expectTypeOf<Extract<DataStreamFrame, { type: "status" }>["status"]>().toEqualTypeOf<number>();
    expectTypeOf<Extract<DataStreamFrame, { ok: false }>["error"]>().toEqualTypeOf<DataError>();
  });

  it("types failed frames with a code from a fixed set", () => {
    expectTypeOf<DataErrorCode>().toEqualTypeOf<"not_found" | "loader_failed" | "timeout" | "forbidden" | "bad_path">();
    expectTypeOf<DataError["code"]>().toEqualTypeOf<DataErrorCode>();
    const safe: DataError = { code: "timeout" };
    expectTypeOf(safe).toEqualTypeOf<DataError>();
    // @ts-expect-error code is required
    const noCode: DataError = { message: "x" };
    // @ts-expect-error not an error code
    const badCode: DataError = { code: "EOF" };
    void noCode;
    void badCode;
  });
});
