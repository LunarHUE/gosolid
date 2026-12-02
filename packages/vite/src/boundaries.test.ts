import { describe, expect, it } from "vitest";
import { clientModuleMarker, clientModulesIn, moduleSide, stripClientOnlyLoaders } from "./boundaries.js";

describe("moduleSide", () => {
  it("reads .client and .server from the file name", () => {
    expect(moduleSide("/app/src/Terminal.client.tsx")).toBe("client");
    expect(moduleSide("/app/src/db.server.ts?v=1")).toBe("server");
    expect(moduleSide("/app/src/routes/page.client.ts")).toBe("client");
    expect(moduleSide("/app/src/client.tsx")).toBeUndefined();
    expect(moduleSide("/app/src/Terminal.client.css")).toBeUndefined();
  });
});

describe("stripClientOnlyLoaders", () => {
  it("blanks the loader and keeps every position", () => {
    const code = [
      `import { clientOnly } from "@lunarhue/gosolid";`,
      `const Terminal = clientOnly(() => import("./Terminal.client"));`,
      `const Map = clientOnly(`,
      `  () => import("./Map"),`,
      `);`,
      `export const after = 1;`,
    ].join("\n");
    const out = stripClientOnlyLoaders(code, "/app/src/page.tsx");
    expect(out).toBe(
      [
        `import { clientOnly } from "@lunarhue/gosolid";`,
        `const Terminal = clientOnly(                                 );`,
        `const Map = clientOnly(`,
        `                        `,
        `);`,
        `export const after = 1;`,
      ].join("\n"),
    );
    expect(out).toHaveLength(code.length);
  });

  it("follows renamed and namespace imports, in TSX", () => {
    const code = [
      `import * as sg from "@lunarhue/gosolid";`,
      `import { clientOnly as only } from "@lunarhue/gosolid";`,
      `const A = sg.clientOnly(() => import("./a"));`,
      `const B = only<typeof import("./b").default>(() => import("./b"));`,
      `export default () => <div>é {A && B}</div>;`,
    ].join("\n");
    const out = stripClientOnlyLoaders(code, "/app/src/page.tsx") ?? "";
    expect(out).not.toContain(`import("./a")`);
    expect(out).not.toContain(`() => import("./b")`);
    expect(out).toContain(`export default () => <div>é {A && B}</div>;`);
  });

  it("leaves other clientOnly functions alone", () => {
    const code = `import { clientOnly } from "./mine";\nconst A = clientOnly(() => import("./a"));\n`;
    expect(stripClientOnlyLoaders(code, "/app/a.ts")).toBeUndefined();
    expect(stripClientOnlyLoaders(`const a = 1;\n`, "/app/a.ts")).toBeUndefined();
  });

  it("works past non-ASCII text", () => {
    const code = `import { clientOnly } from "@lunarhue/gosolid";\nconst s = "日本語 🎉";\nconst A = clientOnly(() => import("./a"));\n`;
    expect(stripClientOnlyLoaders(code, "/app/a.ts")).toBe(
      `import { clientOnly } from "@lunarhue/gosolid";\nconst s = "日本語 🎉";\nconst A = clientOnly(                   );\n`,
    );
  });
});

describe("clientModuleMarker", () => {
  it("is found in the bundle, minified or not", () => {
    const marker = clientModuleMarker("src/widget.client.ts");
    expect(clientModulesIn(`var a = 1;${marker}`)).toEqual(["src/widget.client.ts"]);
    expect(clientModulesIn(`globalThis.__gosolid_client_module="__gosolid_client_module:src/a.client.tsx"`)).toEqual(["src/a.client.tsx"]);
    expect(clientModulesIn(`var a = 1;`)).toEqual([]);
  });
});
