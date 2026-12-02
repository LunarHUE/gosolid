import type * as contract from "@lunarhue/gosolid";
import type { Plugin, PluginOption } from "vite";
import { describe, expectTypeOf, it } from "vitest";
import { gosolid, type RouteManifest, type ScannedRoutes, type GoSolidPluginApi } from "./index.js";

describe("gosolid", () => {
  it("is a Vite plugin that fits in a plugins array", () => {
    expectTypeOf(gosolid()).toEqualTypeOf<Plugin<GoSolidPluginApi>>();
    expectTypeOf(gosolid({ routesDir: "app/routes" })).toExtend<PluginOption>();
    expectTypeOf<GoSolidPluginApi["routes"]>().returns.toEqualTypeOf<ScannedRoutes | undefined>();
    // @ts-expect-error routesDir is a string
    gosolid({ routesDir: 1 });
  });
});

describe("RouteManifest", () => {
  it("matches the router's contract type both ways", () => {
    expectTypeOf<RouteManifest>().toExtend<contract.RouteManifest>();
    expectTypeOf<contract.RouteManifest>().toExtend<RouteManifest>();
  });
});
