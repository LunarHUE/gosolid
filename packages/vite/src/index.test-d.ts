import type { Plugin, PluginOption } from "vite";
import { describe, expectTypeOf, it } from "vitest";
import { solidgo, type ResolvedSolidGoOptions } from "./index.js";

describe("solidgo", () => {
  it("is a Vite plugin that fits in a plugins array", () => {
    expectTypeOf(solidgo()).toEqualTypeOf<Plugin<ResolvedSolidGoOptions>>();
    expectTypeOf(solidgo({ routesDir: "app/routes" })).toExtend<PluginOption>();
    // @ts-expect-error routesDir is a string
    solidgo({ routesDir: 1 });
  });
});
