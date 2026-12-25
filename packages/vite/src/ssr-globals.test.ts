import { describe, expect, it } from "vitest";
import { findSsrGlobalReads } from "./ssr-globals.js";

const globals = (code: string): string[] => findSsrGlobalReads(code, "src/page.tsx").map((finding) => finding.global);

const guarded = (code: string): string[] => globals(`import { isServer } from "@solidjs/web";\nconst compact = false;\n${code}`);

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

  it.each(["(window as unknown as { name: string }).name", "window!.name", "(window satisfies unknown)", "(window as any)!.name"])(
    "flags %s at module scope and in a memo (#296)",
    (read) => {
      expect(findSsrGlobalReads(`export const name = ${read};`, "src/page.tsx").map((f) => [f.rule, f.global])).toEqual([["module-scope", "window"]]);
      const memo = `import { createMemo } from "solid-js";\nexport default () => { const name = createMemo(() => ${read}); return name; };`;
      expect(findSsrGlobalReads(memo, "src/page.tsx").map((f) => [f.rule, f.primitive, f.global])).toEqual([["solid-compute", "createMemo", "window"]]);
    },
  );

  it("flags an angle-bracket cast in a .ts file (#296)", () => {
    expect(findSsrGlobalReads(`export const name = (<any>window).name;`, "src/page.ts").map((f) => f.global)).toEqual(["window"]);
  });

  it("finds a cast callback and a memo inside a cast (#296)", () => {
    expect(globals(`import { createMemo } from "solid-js";\nexport const f = () => createMemo((() => window.name) as () => string) as unknown;`)).toEqual(["window"]);
  });

  it("ignores types, guarded casts and assignment through a cast (#296)", () => {
    expect(
      globals(`
        import { isServer } from "@solidjs/web";
        type Win = typeof window;
        const local = {} as Document;
        const a = typeof (window as unknown) !== "undefined" ? window!.name : "";
        const b = (isServer as boolean) ? "" : (window as Win).name;
        (location as unknown) = "/";
      `),
    ).toEqual([]);
  });

  it.each([
    `export { Document } from "../document.tsx";`,
    `import { Shared } from "./shared";\nexport { Shared as Document };`,
    `export { location } from "./geo";`,
    `export { place as location } from "./geo";`,
    `export * as history from "./geo";`,
  ])("ignores the re-export %s (#298)", (code) => {
    expect(globals(code)).toEqual([]);
  });

  it("still scans exported declarations and defaults (#298)", () => {
    expect(globals(`export const a = window.name;\nexport default document.title;`)).toEqual(["window", "document"]);
  });

  it.each([
    "for (const location of stops) out.push(location.name);",
    "for (const { location, at: [history] } of stops) { out.push(location, history); }",
    "for (const location in stops) out.push(location);",
    "for (let screen = 0; screen < 3; screen++) out.push(screen);",
    "for (var location of stops) {}\nout.push(location);",
    "switch (stops.length) { case 1: const location = 1; out.push(location); }",
    "class Stop { static { const location = 1; out.push(location); } }",
    "const Stop = class Node { static self = Node; };",
    "enum Node { A }\nout.push(Node.A);",
    "self: for (;;) { break self; }",
  ])("ignores names bound by %s (#298)", (code) => {
    expect(globals(`const stops = [], out = [];\n${code}`)).toEqual([]);
    expect(globals(`import { createMemo } from "solid-js";\nexport const f = (stops, out) => createMemo(() => { ${code} });`)).toEqual([]);
  });

  it("ignores loop bindings a memo closes over (#298)", () => {
    expect(globals(`import { createMemo } from "solid-js";\nexport function f(stops) { for (const location of stops) createMemo(() => location.name); }`)).toEqual([]);
  });

  it("flags real reads in and around loops (#298)", () => {
    expect(globals(`for (const stop of window.stops) document.write(stop);`)).toEqual(["window", "document"]);
    expect(globals(`for (const location of []) {}\nexport const here = location.href;`)).toEqual(["location"]);
    expect(globals(`switch (location.hash) { case "": { const location = 1; } }`)).toEqual(["location"]);
    expect(globals(`function f() { var location = 1; }\nexport const here = location.href;`)).toEqual(["location"]);
  });

  it.each([
    `export const a = isServer || compact ? "server" : String(window.innerWidth);`,
    `export const a = compact || typeof window === "undefined" ? "server" : window.innerWidth;`,
    `export const a = isServer || compact || window.innerWidth;`,
    `export const a = !(isServer || compact) && window.innerWidth;`,
    `export const a = isServer && typeof window === "undefined" ? 0 : window.innerWidth;`,
    `if (isServer || compact) {} else { window.name; }`,
  ])("accepts the guard in %s (#298)", (code) => {
    expect(guarded(code)).toEqual([]);
  });

  it.each([
    `export const a = isServer && compact ? "server" : window.innerWidth;`,
    `export const a = isServer || compact ? window.innerWidth : 0;`,
    `export const a = !isServer || compact ? window.innerWidth : 0;`,
    `export const a = compact || window.innerWidth;`,
  ])("still flags %s (#298)", (code) => {
    expect(guarded(code)).toEqual(["window"]);
  });
});
