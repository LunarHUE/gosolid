import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hasDefaultExport, writeClientTypes } from "./client-types.js";

describe("hasDefaultExport", () => {
  it("reads each way to write one", () => {
    expect(hasDefaultExport(`export default function A() {}\n`)).toBe(true);
    expect(hasDefaultExport(`function A() {}\nexport { B, A as default };\n`)).toBe(true);
    expect(hasDefaultExport(`export { default } from "./a";\n`)).toBe(true);
    expect(hasDefaultExport(`export const a = 1;\nexport { b, defaults };\n`)).toBe(false);
  });
});

describe("writeClientTypes", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const write = (file: string, content = "export default () => null;\n"): void => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  };
  const run = (enabled = true) => writeClientTypes(root, { routesDir: "src/routes", outDir: "dist", enabled });

  it("writes one file beside each component with a default export", () => {
    root = mkdtempSync(join(tmpdir(), "gosolid-client-types-"));
    write("src/Chart.client.tsx");
    write("src/routes/map/Map.client.tsx");
    write("src/routes/map/page.client.tsx");
    write("src/named.client.tsx", "export const a = 1;\n");
    write("src/utility.client.ts");
    write("node_modules/x/Chart.client.tsx");
    write("dist/Chart.client.tsx");
    write(".cache/Chart.client.tsx");
    expect(new Set(run().written)).toEqual(new Set(["src/Chart.d.client.ts", "src/routes/map/Map.d.client.ts"]));
    const before = statSync(join(root, "src/Chart.d.client.ts")).mtimeMs;
    expect(run()).toEqual({ written: [], removed: [] });
    expect(statSync(join(root, "src/Chart.d.client.ts")).mtimeMs).toBe(before);
  });

  it("deletes its own stale files and leaves hand-written ones alone", () => {
    root = mkdtempSync(join(tmpdir(), "gosolid-client-types-"));
    write("src/Chart.client.tsx");
    write("src/Own.client.tsx");
    write("src/Own.d.client.ts", "export default 1;\n");
    run();
    expect(readFileSync(join(root, "src/Own.d.client.ts"), "utf8")).toBe("export default 1;\n");
    rmSync(join(root, "src/Chart.client.tsx"));
    expect(run().removed).toEqual(["src/Chart.d.client.ts"]);
    write("src/Chart.client.tsx");
    run();
    expect(run(false).removed).toEqual(["src/Chart.d.client.ts"]);
    expect(existsSync(join(root, "src/Own.d.client.ts"))).toBe(true);
  });
});
