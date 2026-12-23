import { describe, expect, it } from "vitest";
import { stripClientOnlyLoaders } from "./boundaries.js";
import { rewriteClientImports } from "./client-imports.js";

const rewrite = (code: string) => rewriteClientImports(code, "/app/src/page.tsx", (source) => Promise.resolve(/\.client(\.tsx)?$/.test(source)));
const helper = `import { clientOnly as __gosolid_clientOnly } from "@lunarhue/gosolid";`;

describe("rewriteClientImports", () => {
  it("declares the component on the first line and keeps every other line", async () => {
    const code = [`import a from "./a";`, `import Chart from "./Chart.client";`, `export default () => <Chart é="日本" />;`].join("\n");
    const { code: out = "", unsupported } = await rewrite(code);
    const lines = out.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe(`${helper} const Chart = /*#__PURE__*/ __gosolid_clientOnly(() => import("./Chart.client")); import a from "./a";`);
    expect(lines[1]?.trim()).toBe("");
    expect(lines[2]).toBe(`export default () => <Chart é="日本" />;`);
    expect(unsupported.size).toBe(0);
    // The server bundle then loses the loader.
    expect(stripClientOnlyLoaders(out, "/app/src/page.tsx")).not.toContain("./Chart.client");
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
    expect(code).toContain(`import { helper as h } from "./A.client"; import * as b from "./B.client";`);
    expect(code?.split("\n")).toHaveLength(6);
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
});
