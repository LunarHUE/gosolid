import { describe, expect, it } from "vitest";
import { clientModuleMarker, clientModulesIn, moduleSide, stripClientOnlyLoaders, stripDocument } from "./boundaries.js";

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

const withBrand = (rest: string): string | undefined =>
  stripDocument(`import { brand } from "../lib/brand.server";\nexport function Document() { return <title>{brand}</title>; }\n${rest}\n`, "layout.tsx");

describe("stripDocument", () => {
  const layout = [
    `import "./app.css";`,
    `import { Head, Scripts, type DocumentProps } from "@lunarhue/gosolid/server";`,
    `import { theme } from "./theme";`,
    `export function Document(props: DocumentProps) {`,
    `  return <html data-theme={theme}><head><Head /></head><body>{props.children}<Scripts /></body></html>;`,
    `}`,
    `export default function Layout(props: { children?: unknown }) {`,
    `  return <div class={theme}>{props.children}</div>;`,
    `}`,
    "",
  ].join("\n");

  it("blanks Document and the imports only it uses, keeping every line", () => {
    const code = stripDocument(layout, "/app/src/routes/layout.tsx");
    expect(code?.split("\n")).toHaveLength(layout.split("\n").length);
    expect(code).toContain(`import "./app.css";`);
    expect(code).toContain(`import { theme } from "./theme";`);
    expect(code).toContain("export default function Layout");
    expect(code).not.toContain("gosolid/server");
    expect(code).not.toContain("Document");
  });

  it("blanks export const Document", () => {
    const code = stripDocument(`import { Head } from "@lunarhue/gosolid/router";\nexport const Document = () => <Head />;\nexport default () => null;\n`, "layout.tsx");
    expect(code).not.toContain("Head");
    expect(code).toContain("export default () => null;");
  });

  it("keeps an import the rest of the module also uses", () => {
    const code = stripDocument(`import { Head } from "./head";\nexport function Document() { return Head(); }\nexport default () => Head();\n`, "layout.ts");
    expect(code).toContain(`import { Head } from "./head";`);
  });

  it.each([
    `export default () => <div class="brand" />;`,
    `// brand\nexport default () => null;`,
    `export default () => <div>{/* brand */} brand</div>;`,
    "export default () => `brand`;",
    `export default (props) => <div data-x={props.brand} />;`,
    `export default () => <Shell brand={{ brand: 1 }} />;`,
    `export default () => <brand />;`,
    `type Brand = typeof brand;\nexport default () => null;`,
  ])("drops an import the rest only names without reading: %s (#301)", (rest) => {
    const code = withBrand(rest);
    expect(code).not.toContain("brand.server");
    expect(code).toContain(rest);
  });

  it.each([
    `export default () => <div class={brand} />;`,
    `export default () => ({ brand });`,
    `export default () => ({ [brand]: 1 });`,
    `export default (props) => props[brand];`,
    `export default () => <brand.Logo />;`,
    `export default () => <p {...brand} />;`,
    `export default () => (brand as string)!;`,
    "export default () => `${brand}`;",
    `export { brand };`,
    `enum Names { A = brand }`,
  ])("keeps an import the rest reads: %s (#301)", (rest) => {
    expect(withBrand(rest)).toContain("brand.server");
  });

  it("returns undefined without a Document export", () => {
    expect(stripDocument(`export default () => null;\n`, "layout.tsx")).toBeUndefined();
    expect(stripDocument(`const Document = 1;\nexport default () => Document;\n`, "layout.tsx")).toBeUndefined();
  });
});
