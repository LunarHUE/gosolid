import { describe, expectTypeOf, it } from "vitest";
import type { Viewer } from "./fixtures/app.js";
import { defineMeta, type InferContext, type MiddlewareContext } from "./index.js";

const root = { meta: defineMeta({ auth: { session: "optional" } }) };
const authed = { meta: defineMeta({ auth: { session: "required" } }) };
const member = { meta: defineMeta({ org: { access: "member" } }) };
const open = { meta: defineMeta({ org: { access: "public" } }) };
const plain = { default: () => null };

describe("InferContext", () => {
  it("gives each middleware named in the chain its context", () => {
    expectTypeOf<InferContext<[typeof authed, typeof plain]>>().toEqualTypeOf<{ readonly auth: { readonly viewer: Viewer } }>();
    // oxlint-disable-next-line typescript/no-generated-empty-object-type
    expectTypeOf<keyof InferContext<[typeof plain]>>().toEqualTypeOf<never>();
  });

  it("picks the member of a rule-narrowed entry the rule names", () => {
    expectTypeOf<InferContext<[typeof member]>["org"]>().toEqualTypeOf<{ readonly org: string; readonly member: Viewer }>();
    expectTypeOf<InferContext<[typeof open]>["org"]>().toEqualTypeOf<{ readonly org: string }>();
  });

  it("lets the innermost module's rule win", () => {
    expectTypeOf<InferContext<[typeof open, typeof member]>["org"]>().toEqualTypeOf<{ readonly org: string; readonly member: Viewer }>();
    expectTypeOf<InferContext<[typeof member, typeof open]>["org"]>().toEqualTypeOf<{ readonly org: string }>();
    expectTypeOf<keyof InferContext<[typeof root, typeof member, typeof plain]>>().toEqualTypeOf<"auth" | "org">();
  });

  it("falls back to every member's context for a rule none matches", () => {
    expectTypeOf<MiddlewareContext<"org", { access: string }>>().toEqualTypeOf<
      { readonly org: string; readonly member: Viewer } | { readonly org: string }
    >();
  });
});
