import * as v from "valibot";
import { describe, expectTypeOf, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  cap,
  defineData,
  defineMeta,
  param,
  type CapabilityRef,
  type DataRead,
  type DataStatus,
  type InferData,
  type InferSearch,
  type ParamRef,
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
});
