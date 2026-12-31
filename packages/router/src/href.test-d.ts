import { describe, expectTypeOf, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import { defineClientCapability, href, type HrefArgs, type HrefOptions, type InferContract, type JsonValue, type RouteContract, type RouteHasNoSearchSchema, type RouteId, type RouteMeta, type RouteParams, type RouteSearch } from "./index.js";

// Generic over the route, as an app's own link helper is.
const link = <const Route extends RouteId>(route: Route, ...args: HrefArgs<Route>): string => href(route, ...args);

describe("href", () => {
  it("takes the ids in RouteRegistry", () => {
    expectTypeOf<RouteId>().toEqualTypeOf<"/" | "/machines/[id]" | "/docs/[...path]" | "/guides/[[...slug]]">();
    expectTypeOf<RouteParams<"/machines/[id]">>().toEqualTypeOf<{ readonly id: string }>();
    // @ts-expect-error no such route
    href("/nope");
  });

  it("requires params when the route has them", () => {
    expectTypeOf(href("/machines/[id]", { params: { id: "m1" } })).toEqualTypeOf<string>();
    // @ts-expect-error the route needs its params
    href("/machines/[id]");
    // @ts-expect-error params is required
    href("/machines/[id]", { search: { tab: "logs" } });
    // @ts-expect-error id is missing
    href("/machines/[id]", { params: {} });
  });

  it("lets an optional catch-all's param be left out", () => {
    expectTypeOf(href("/guides/[[...slug]]")).toEqualTypeOf<string>();
    expectTypeOf(href("/guides/[[...slug]]", { params: {} })).toEqualTypeOf<string>();
    expectTypeOf(href("/guides/[[...slug]]", { params: { slug: undefined } })).toEqualTypeOf<string>();
    expectTypeOf(href("/guides/[[...slug]]", { params: { slug: "a/b" } })).toEqualTypeOf<string>();
    // @ts-expect-error the slug is a string
    href("/guides/[[...slug]]", { params: { slug: 1 } });
    // @ts-expect-error a splat is required
    href("/docs/[...path]");
  });

  it("makes options optional when the route has no params", () => {
    expectTypeOf(href("/")).toEqualTypeOf<string>();
    expectTypeOf(href("/", { hash: "top" })).toEqualTypeOf<string>();
  });

  it("checks search against the route's schema output", () => {
    href("/machines/[id]", { params: { id: "m1" }, search: { tab: "overview" } });
    // @ts-expect-error not a tab
    href("/machines/[id]", { params: { id: "m1" }, search: { tab: "metrics" } });
    expectTypeOf<NonNullable<HrefOptions<"/machines/[id]">["search"]>>().toEqualTypeOf<{ readonly tab?: "overview" | "logs" }>();
  });

  it("names the missing schema for a search key on a route without one", () => {
    expectTypeOf<NonNullable<HrefOptions<"/">["search"]>[string]>().toEqualTypeOf<RouteHasNoSearchSchema | undefined>();
    expectTypeOf<RouteSearch<"/">>().toEqualTypeOf<{ readonly [key: string]: never }>();
    // @ts-expect-error "/" has no search schema
    href("/", { search: { tab: "logs" } });
    href("/", { search: {} });
    href("/", { search: { tab: undefined } });
  });

  it("compiles in a wrapper that is generic over the route", () => {
    expectTypeOf(link("/", { search: {} })).toEqualTypeOf<string>();
    link("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" } });
    // @ts-expect-error "/" has no search schema
    link("/", { search: { tab: "logs" } });
  });
});

describe("RouteMeta", () => {
  it("is the effective meta in the registry, or nothing for an entry without it", () => {
    expectTypeOf<RouteMeta<"/machines/[id]">>().toEqualTypeOf<{ readonly peek: { readonly surface: "peek" } }>();
    // oxlint-disable-next-line typescript/no-generated-empty-object-type
    expectTypeOf<keyof RouteMeta<"/">>().toEqualTypeOf<never>();
    // @ts-expect-error no such route
    // oxlint-disable-next-line typescript/no-generated-empty-object-type
    expectTypeOf<RouteMeta<"/nope">>();
  });
});

describe("RouteContract", () => {
  it("is the contract in the registry, or undefined for an entry without one", () => {
    expectTypeOf<RouteContract<"/machines/[id]">>().toEqualTypeOf<{ input?: { draft: string }; result: Machine }>();
    expectTypeOf<RouteContract<"/">>().toEqualTypeOf<undefined>();
    // @ts-expect-error no such route
    expectTypeOf<RouteContract<"/nope">>();
  });

  it("turns only any into undefined", () => {
    // oxlint-disable-next-line typescript/no-explicit-any
    expectTypeOf<InferContract<any>>().toEqualTypeOf<undefined>();
    expectTypeOf<InferContract<unknown>>().toEqualTypeOf<unknown>();
    expectTypeOf<InferContract<never>>().toEqualTypeOf<never>();
    // oxlint-disable-next-line typescript/no-explicit-any
    expectTypeOf<InferContract<{ result: any }>>().toEqualTypeOf<{ result: any }>();
    expectTypeOf<InferContract<{ kind: "a" } | { kind: "b" }>>().toEqualTypeOf<{ kind: "a" } | { kind: "b" }>();
  });
});

describe("defineClientCapability", () => {
  it("types a registered capability's hooks from ServerCapabilities", () => {
    const remove = defineClientCapability("machine.get", {
      hydrate(input, payload) {
        expectTypeOf(input).toEqualTypeOf<{ readonly id: string }>();
        expectTypeOf(payload).toEqualTypeOf<Machine>();
      },
    });
    defineClientCapability("graphql", {
      hydrate(input, payload) {
        expectTypeOf(input).toEqualTypeOf<{ readonly [key: string]: JsonValue }>();
        expectTypeOf(payload).toEqualTypeOf<unknown>();
      },
    });
    expectTypeOf(remove).toEqualTypeOf<() => void>();
  });
});
