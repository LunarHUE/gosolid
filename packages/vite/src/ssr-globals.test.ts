import { describe, expect, it } from "vitest";
import { findSsrGlobalReads } from "./ssr-globals.js";

describe("findSsrGlobalReads (GS104)", () => {
  it("flags unguarded browser global reads at module scope (Rule A)", () => {
    const findings = findSsrGlobalReads(`const width = window.innerWidth;\nexport const x = width;\n`, "src/page.tsx");
    expect(findings).toHaveLength(1);
    expect(findings[0]?.code).toBe("GS104");
    expect(findings[0]?.rule).toBe("module-scope");
    expect(findings[0]?.global).toBe("window");
    expect(findings[0]?.line).toBe(1);
  });

  it("ignores guarded, shadowed, and non-reference module-scope code", () => {
    const clean = `
      import { isServer } from "@solidjs/web";
      const hasWin = typeof window !== "undefined";
      const a = typeof window !== "undefined" ? window.innerWidth : 0;
      const b = !isServer && document.title;
      const c = isServer ? "" : localStorage.getItem("k");
      if (!isServer) {
        console.log(navigator.userAgent);
      }
      const obj = { window: 1 };
      const prop = obj.window;
      function onClick() {
        return window.location.href;
      }
      function shadowed(window: number) {
        return window + 1;
      }
      export { hasWin, a, b, c, prop, onClick, shadowed };
    `;
    expect(findSsrGlobalReads(clean, "src/safe.tsx")).toEqual([]);
  });

  it("flags browser global reads inside the first function of Solid 2 createEffect/createMemo/createRenderEffect (Rule B)", () => {
    const src = `
      import { createEffect, createMemo, createRenderEffect } from "solid-js";
      export function Page() {
        createEffect(() => window.innerWidth, (w) => { document.title = String(w); });
        createMemo(() => localStorage.getItem("theme"));
        createRenderEffect(() => matchMedia("(dark)").matches);
        return null;
      }
    `;
    const findings = findSsrGlobalReads(src, "src/routes/page.tsx");
    expect(findings.map((f) => [f.rule, f.primitive, f.global])).toEqual([
      ["solid-compute", "createEffect", "window"],
      ["solid-compute", "createMemo", "localStorage"],
      ["solid-compute", "createRenderEffect", "matchMedia"],
    ]);
  });

  it("ignores second function of createEffect, early isServer return, and ssrSource: 'client'", () => {
    const src = `
      import { createEffect } from "solid-js";
      import { isServer } from "@solidjs/web";
      export function Page() {
        createEffect(() => 1, () => { window.scrollTo(0, 0); });
        createEffect(() => {
          if (isServer) return;
          return window.innerWidth;
        });
        createEffect(() => window.innerWidth, () => {}, { ssrSource: "client" });
        return null;
      }
    `;
    expect(findSsrGlobalReads(src, "src/routes/page.tsx")).toEqual([]);
  });
});
