import { describe, expect, it } from "vitest";
import { stripClientOnlyLoaders } from "./boundaries.js";
import { rewriteClientImports, type ClientImporter } from "./client-imports.js";

const rewrite = (code: string, importer: ClientImporter = "universal") =>
  rewriteClientImports(code, "/app/src/page.tsx", importer, (source) => Promise.resolve(/\.client(\.tsx)?$/.test(source)));
const helper = `import { clientOnly as __gosolid_clientOnly } from "@lunarhue/gosolid";`;

describe("rewriteClientImports", () => {
  it("declares the component on the first line and keeps every other line", async () => {
    const code = [`import a from "./a";`, `import Chart from "./Chart.client";`, `export default () => <Chart é="日本" />;`].join("\n");
    const { code: out = "", unsupported } = await rewrite(code);
    const lines = out.split("\n");
    // The helper's import adds a line at the end.
    expect(lines.slice(3)).toEqual([helper, ""]);
    expect(lines[0]).toBe(`const Chart = /*#__PURE__*/ __gosolid_clientOnly(() => import("./Chart.client")); import a from "./a";`);
    expect(lines[1]?.trim()).toBe("");
    expect(lines[2]).toBe(`export default () => <Chart é="日本" />;`);
    expect(unsupported.size).toBe(0);
    // The server bundle then loses the loader.
    expect(stripClientOnlyLoaders(out, "/app/src/page.tsx")).not.toContain("./Chart.client");
  });

  it("imports the component from the module that shares it, after the module's own imports", async () => {
    const code = [`import Chart, { type P } from "./Chart.client";`, `import a, {`, `  b,`, `} from "./a";`, `export { Chart };`].join("\n");
    const { code: out, unsupported } = await rewriteClientImports(code, "/app/src/page.tsx", "universal", (source) =>
      Promise.resolve(source.endsWith(".client") && `shared:${source}`),
    );
    expect(out).toBe(`\nimport a, {\n  b,\n} from "./a";\nexport { Chart };\nimport Chart from "shared:./Chart.client";\n`);
    expect(unsupported.size).toBe(0);
  });

  it("takes default written as a named import, and drops inline types", async () => {
    const { code, unsupported } = await rewrite(`import { default as Chart, type Props } from "./Chart.client";\nimport { type Other } from "./Other.client";\n`);
    expect(code).toContain("const Chart = ");
    expect(code).not.toContain("Props");
    expect(code).not.toContain("Other");
    expect(unsupported.size).toBe(0);
  });

  it("keeps named and namespace imports that sit beside the default, and reports them", async () => {
    const { code, unsupported } = await rewrite(`import A, {\n  helper as h,\n  type T,\n} from "./A.client";\nimport B, * as b from "./B.client";\nvoid 0;`);
    const lines = code?.split("\n") ?? [];
    expect(lines[0]).toMatch(/import \{ helper as h \} from "\.\/A\.client";$/);
    expect(lines[4]).toBe(`import * as b from "./B.client";`);
    expect(lines[5]).toBe("void 0;");
    expect([...unsupported]).toEqual([
      ["./A.client", "named"],
      ["./B.client", "namespace"],
    ]);
  });

  it("reports re-exports and side-effect imports, and leaves them in place", async () => {
    const code = `export { default as A } from "./A.client";\nexport * from "./B.client";\nimport "./C.client";\n`;
    const found = await rewrite(code);
    expect(found.code).toBeUndefined();
    expect([...found.unsupported]).toEqual([
      ["./A.client", "re-export"],
      ["./B.client", "re-export"],
      ["./C.client", "side-effect"],
    ]);
  });

  it("leaves type imports, dynamic imports and other modules alone", async () => {
    const code = `import type Chart from "./Chart.client";\nexport type { P } from "./Chart.client";\nexport type * from "./Chart.client";\nimport x, { y } from "./x";\nconst load = () => import("./Chart.client");\n`;
    const found = await rewrite(code);
    expect(found.code).toBeUndefined();
    expect(found.unsupported.size).toBe(0);
  });

  it("keeps the static import, in its place, in a browser-only module", async () => {
    const { code = "" } = await rewrite(`import "./polyfill";\nimport Chart, {\n  helper,\n  type P,\n} from "./Chart.client";\nimport { type Q } from "./Q.client";\nvoid Chart;\n`, "browser");
    const lines = code.split("\n");
    expect(lines[0]).toBe(`const Chart = /*#__PURE__*/ __gosolid_eagerClient(() => __gosolid_client0); import "./polyfill";`);
    expect(lines[1]).toBe(`import __gosolid_client0 from "./Chart.client"; import { helper } from "./Chart.client";`);
    expect(lines[5]).toBe(`import { type Q } from "./Q.client";`);
    expect(lines[6]).toBe("void Chart;");
    expect(code).toContain(`import { eagerClientComponent as __gosolid_eagerClient } from "@lunarhue/gosolid";`);
    expect(code).not.toContain("import(");
  });

  it("wraps a default a browser-only module re-exports", async () => {
    const { code = "" } = await rewrite(`export { default as Chart, helper } from "./Chart.client";\nexport { default } from "./Map.client";\n`, "browser");
    expect(code).toContain(`import __gosolid_client0 from "./Chart.client"; export { __gosolid_export0 as Chart }; export { helper } from "./Chart.client";`);
    expect(code).toContain(`import __gosolid_client1 from "./Map.client"; export { __gosolid_export1 as default };`);
  });

  it("leaves an import with the extension alone in a browser-only module, as its types are the component's own", async () => {
    expect((await rewrite(`import Chart from "./Chart.client.tsx";\nexport { default } from "./Map.client.tsx";\n`, "browser")).code).toBeUndefined();
  });
});
