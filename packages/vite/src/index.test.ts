import { describe, expect, it } from "vitest";
import solidgoDefault, { resolveOptions, solidgo } from "./index.js";

describe("solidgo", () => {
  it("returns a named pre plugin", () => {
    const plugin = solidgo();
    expect(plugin.name).toBe("lunarhue:solidgo");
    expect(plugin.enforce).toBe("pre");
    expect(solidgoDefault).toBe(solidgo);
  });

  it("fills in default options", () => {
    expect(solidgo().api).toEqual({ routesDir: "src/routes", generatedDir: ".solidgo" });
  });

  it("keeps options it was given", () => {
    expect(resolveOptions({ routesDir: "app/routes" })).toEqual({ routesDir: "app/routes", generatedDir: ".solidgo" });
  });
});
