import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "./cli-types.js";

describe("gosolid-vite types CLI", () => {
  let dir: string | undefined;

  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  const makeApp = (routesDir = "src/routes"): string => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-vite-cli-"));
    mkdirSync(join(dir, routesDir, "items", "[id]"), { recursive: true });
    writeFileSync(join(dir, routesDir, "layout.tsx"), "export default function Layout() { return null; }\n");
    writeFileSync(join(dir, routesDir, "page.tsx"), "export default function Home() { return null; }\n");
    writeFileSync(join(dir, routesDir, "items", "[id]", "page.tsx"), "export default function Item() { return null; }\n");
    return dir;
  };

  it("writes .gosolid route types with default directories and is idempotent", () => {
    const root = makeApp();
    const out: string[] = [];
    const err: string[] = [];

    const code1 = runCli(["types"], { cwd: root, out: (l) => out.push(l), err: (l) => err.push(l) });
    expect(code1).toBe(0);
    expect(err).toEqual([]);
    expect(out[0]).toContain("wrote 4 files");
    expect(existsSync(join(root, ".gosolid/routes.gen.d.ts"))).toBe(true);
    expect(existsSync(join(root, ".gosolid/types/$types.d.ts"))).toBe(true);
    expect(readFileSync(join(root, ".gosolid/types/$types.d.ts"), "utf8")).toContain('import type { JSX } from "@solidjs/web";');
    expect(existsSync(join(root, ".gosolid/types/items/[id]/$types.d.ts"))).toBe(true);

    const out2: string[] = [];
    const code2 = runCli(["types"], { cwd: root, out: (l) => out2.push(l), err: (l) => err.push(l) });
    expect(code2).toBe(0);
    expect(out2[0]).toContain("up to date");
  });

  it("supports --routes, --out and --root flags (space and = forms)", () => {
    const root = makeApp("app/pages");
    const out: string[] = [];
    const err: string[] = [];

    const code = runCli(["types", "--routes", "app/pages", "--out=.gen", `--root=${root}`], {
      cwd: tmpdir(),
      out: (l) => out.push(l),
      err: (l) => err.push(l),
    });
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(existsSync(join(root, ".gen/routes.gen.d.ts"))).toBe(true);
    expect(existsSync(join(root, ".gen/types/items/[id]/$types.d.ts"))).toBe(true);
  });

  it("writes the types of *.client.tsx components, and removes them with --no-client-boundaries", () => {
    const root = makeApp();
    writeFileSync(join(root, "src/Chart.client.tsx"), "export default function Chart() { return null; }\n");
    const out: string[] = [];
    expect(runCli(["types"], { cwd: root, out: (l) => out.push(l) })).toBe(0);
    expect(out[1]).toBe("gosolid-vite: wrote 1 file beside *.client.tsx components");
    expect(existsSync(join(root, "src/Chart.d.client.ts"))).toBe(true);
    expect(runCli(["types", "--no-client-boundaries"], { cwd: root, out: (l) => out.push(l) })).toBe(0);
    expect(out.at(-1)).toBe("gosolid-vite: removed 1 stale file beside *.client.tsx components");
    expect(existsSync(join(root, "src/Chart.d.client.ts"))).toBe(false);
  });

  it("prints help and reports missing routes directory or unknown commands", () => {
    const out: string[] = [];
    const err: string[] = [];

    expect(runCli(["--help"], { out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(0);
    expect(out[0]).toContain("Usage: gosolid-vite types");

    expect(runCli(["bogus"], { out: (l) => out.push(l), err: (l) => err.push(l) })).toBe(1);
    expect(err[0]).toContain('unknown command "bogus"');

    const empty = mkdtempSync(join(tmpdir(), "gosolid-vite-empty-"));
    dir = empty;
    const err2: string[] = [];
    expect(runCli(["types"], { cwd: empty, out: () => {}, err: (l) => err2.push(l) })).toBe(1);
    expect(err2[0]).toContain("routes directory does not exist");
  });
});
