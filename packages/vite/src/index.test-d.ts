import type * as contract from "@lunarhue/solidgo";
import type { Plugin, PluginOption } from "vite";
import { describe, expectTypeOf, it } from "vitest";
import { solidgo, type RouteManifest, type ScannedRoutes, type SolidGoPluginApi } from "./index.js";

describe("solidgo", () => {
  it("is a Vite plugin that fits in a plugins array", () => {
    expectTypeOf(solidgo()).toEqualTypeOf<Plugin<SolidGoPluginApi>>();
    expectTypeOf(solidgo({ routesDir: "app/routes" })).toExtend<PluginOption>();
    expectTypeOf<SolidGoPluginApi["routes"]>().returns.toEqualTypeOf<ScannedRoutes | undefined>();
    // @ts-expect-error routesDir is a string
    solidgo({ routesDir: 1 });
  });
});

describe("RouteManifest", () => {
  it("matches the router's contract type both ways", () => {
    expectTypeOf<RouteManifest>().toExtend<contract.RouteManifest>();
    expectTypeOf<contract.RouteManifest>().toExtend<RouteManifest>();
  });
});
