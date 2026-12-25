import { describe, expect, it } from "vitest";
import { symbolicateStack, type RawSourceMap } from "./sourcemap.js";

// Where a frame of a bundle in mapDir, built from source, maps to.
const frame = (source: string, mapDir: string, absolute?: boolean): string =>
  symbolicateStack("at f (ssr.js:1:1)", { sources: [source], mappings: "AAAA" }, "/ws/app", mapDir, absolute);

describe("symbolicateStack", () => {
  it("rewrites ssr.js frames to relative source locations", () => {
    // Line 1 col 0 -> source 0 line 0 col 0 (AAAA)
    // Line 2 col 4 -> source 0 line 9 col 2 (IASA: +4 genCol, +0 src, +9 line, +2 col -> I=4, A=0, S=9, E=2 -> IASE)
    const map: RawSourceMap = {
      sources: ["/app/src/routes/page.tsx"],
      mappings: "AAAA;IASE",
    };
    const stack = "quickjs: ReferenceError: window is not defined\n    at Page (ssr.js:2:5)\n    at render (ssr.js:1:1)";
    const mapped = symbolicateStack(stack, map, "/app");
    expect(mapped).toContain("at Page (src/routes/page.tsx:10:3)");
    expect(mapped).toContain("at render (src/routes/page.tsx:1:1)");
  });

  it("resolves relative sources from the bundle's folder", () => {
    expect(frame("../src/routes/page.tsx", "/ws/app/dist")).toBe("at f (src/routes/page.tsx:1:1)");
    expect(frame("../../../src/routes/page.tsx", "/ws/app/build/web/out")).toBe("at f (src/routes/page.tsx:1:1)");
    expect(frame("../node_modules/lib/index.js", "/ws/app/dist")).toBe("at f (node_modules/lib/index.js:1:1)");
    // Outside the app, as in a monorepo.
    expect(frame("../../ui/button.tsx", "/ws/app/dist")).toBe("at f (/ws/ui/button.tsx:1:1)");
    expect(frame("/ws/app/src/a.ts", "/ws/app/dist")).toBe("at f (src/a.ts:1:1)");
    expect(frame("virtual:gosolid/routes", "/ws/app/dist")).toBe("at f (virtual:gosolid/routes:1:1)");
  });

  it("gives every file's absolute path when asked", () => {
    expect(frame("../src/routes/page.tsx", "/ws/app/dist", true)).toBe("at f (/ws/app/src/routes/page.tsx:1:1)");
    expect(frame("../../ui/button.tsx", "/ws/app/dist", true)).toBe("at f (/ws/ui/button.tsx:1:1)");
    expect(frame("virtual:gosolid/routes", "/ws/app/dist", true)).toBe("at f (virtual:gosolid/routes:1:1)");
  });

  it("leaves stacks untouched when no map or no ssr.js frames exist", () => {
    const stack = "Error: plain\n    at foo (other.js:1:1)";
    expect(symbolicateStack(stack, undefined, "/app")).toBe(stack);
    expect(symbolicateStack(stack, { sources: [], mappings: "" }, "/app")).toBe(stack);
  });
});
