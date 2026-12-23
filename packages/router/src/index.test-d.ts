import * as v from "valibot";
import { describe, expectTypeOf, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  cap,
  defineRoute,
  optional,
  param,
  query,
  type BoundInput,
  type CapabilityRef,
  type DataError,
  type DataErrorCode,
  type DataRead,
  type DataStreamFrame,
  type DataStatus,
  type HeadDescriptor,
  type InferData,
  type InferSearch,
  type JsonValue,
  type ParamRef,
  type QueryRef,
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

  it("binds strings inside objects and arrays", () => {
    type Input = BoundInput<{ variables: { id: string; filters: readonly string[] } }>;
    expectTypeOf({ variables: { id: param("id"), filters: [query("q")] } }).toMatchTypeOf<Input>();
  });

  it("takes query params for string fields, optional ones included", () => {
    expectTypeOf(query("page")).toEqualTypeOf<QueryRef<"page">>();
    expectTypeOf(cap("machine.search", { q: query("q"), page: query("page"), limit: 20 })).toEqualTypeOf<
      CapabilityRef<"machine.search">
    >();
    cap("machine.search", { q: param("q"), limit: 20 });
    cap("machine.get", { id: query("id") });
    // @ts-expect-error limit is a number, so a query param can't fill it
    cap("machine.search", { q: "x", limit: query("limit") });
  });
});

describe("optional", () => {
  it("keeps the reference's own type, and the read it gives", () => {
    const ref = optional(cap("machine.get", { id: param("id") }));
    expectTypeOf(ref).toEqualTypeOf<CapabilityRef<"machine.get"> & { readonly optional: true }>();
    const page = { route: defineRoute({ data: { summary: ref } }) };
    expectTypeOf<InferData<typeof page>["summary"]>().toEqualTypeOf<DataRead<Machine>>();
    // A typed adapter's own fields survive it.
    interface Typed extends CapabilityRef<"machine.get"> {
      readonly result: { readonly cpu: number };
    }
    expectTypeOf<ReturnType<typeof optional<Typed>>["result"]>().toEqualTypeOf<{ readonly cpu: number }>();
  });
});

describe("defineRoute", () => {
  it("keeps literal middleware rules and checks them", () => {
    const route = defineRoute({ meta: { auth: { session: "required" }, peek: { surface: "peek" } } });
    expectTypeOf(route.meta).toEqualTypeOf<
      | {
          readonly auth: { readonly session: "required" };
          readonly peek: { readonly surface: "peek" };
        }
      | undefined
    >();
    // @ts-expect-error not a session rule
    defineRoute({ meta: { auth: { session: "sometimes" } } });
    // @ts-expect-error not a surface
    defineRoute({ meta: { peek: { surface: "modal" } } });
  });

  it("takes only capability calls as data and a Standard Schema as search", () => {
    expectTypeOf(defineRoute({ data: { list: cap("machine.list", { limit: 5 }) } }).data).toEqualTypeOf<
      { readonly list: CapabilityRef<"machine.list"> } | undefined
    >();
    // @ts-expect-error not a CapabilityRef
    defineRoute({ data: { summary: { id: "m1" } } });
    // @ts-expect-error not a Standard Schema
    defineRoute({ search: { parse: () => ({}) } });
  });

  it("types head's data and search from the keys beside it", () => {
    defineRoute({
      search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
      data: { summary: cap("machine.get", { id: param("id") }) },
      head: ({ data, search, params }) => {
        expectTypeOf(data.summary).toEqualTypeOf<DataRead<Machine>>();
        expectTypeOf(search()).toEqualTypeOf<{ tab: "overview" | "logs" }>();
        expectTypeOf(params).toEqualTypeOf<{ readonly [name: string]: string }>();
        return { title: data.summary.data()?.hostname ?? "Machine" };
      },
    });
  });

  it("types head's context from the route's own meta", () => {
    defineRoute({
      meta: { auth: { session: "required" } },
      head: ({ context }) => ({ title: context.auth.viewer.email }),
    });
    defineRoute({
      head: ({ context }) => {
        expectTypeOf(context).toEqualTypeOf<{ readonly [name: string]: JsonValue }>();
        return {};
      },
    });
  });

  it("takes head as tags or a function, and checks the tags", () => {
    expectTypeOf(defineRoute({ head: { title: "Home" } }).head).toExtend<HeadDescriptor | ((args: never) => HeadDescriptor) | undefined>();
    defineRoute({ head: { title: "Home", meta: [{ name: "description", content: "Fleet" }] } });
    defineRoute({ head: () => ({ title: "Home" }) });
    // @ts-expect-error a typo
    defineRoute({ head: { titel: "Home" } });
    // @ts-expect-error a meta tag with a name needs content
    defineRoute({ head: { meta: [{ name: "description" }] } });
    // @ts-expect-error head returns a HeadDescriptor
    defineRoute({ head: () => ({ title: 1 }) });
  });
});

describe("InferData and InferSearch", () => {
  const page = {
    route: defineRoute({
      data: { summary: cap("machine.get", { id: param("id") }), list: cap("machine.list", { limit: 5 }) },
      search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
    }),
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
    expectTypeOf<InferSearch<{ route: { search: StandardSchemaV1<{ page?: string }, Pager> } }>>().toEqualTypeOf<Pager>();
    expectTypeOf<InferSearch<{ route: { search: { parse: () => Pager } } }>>().toEqualTypeOf<{ readonly [key: string]: never }>();
  });

  it("gives a route without data or search no keys", () => {
    const plain = { route: defineRoute({ head: { title: "Plain" } }) };
    // oxlint-disable-next-line typescript/no-generated-empty-object-type
    expectTypeOf<keyof InferData<typeof plain>>().toEqualTypeOf<never>();
    expectTypeOf<InferSearch<typeof plain>>().toEqualTypeOf<{ readonly [key: string]: never }>();
    expectTypeOf<InferData<{ default: () => null }>>().toEqualTypeOf<{ readonly [key: string]: never }>();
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
