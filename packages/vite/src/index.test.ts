import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import solidgoDefault, { resolveOptions, solidgo } from "./index.js";

describe("solidgo", () => {
  it("returns a named pre plugin", () => {
    const plugin = solidgo();
    expect(plugin.name).toBe("lunarhue:solidgo");
    expect(plugin.enforce).toBe("pre");
    expect(solidgoDefault).toBe(solidgo);
  });

  it("fills in default options", () => {
    expect(solidgo().api).toMatchObject({ routesDir: "src/routes", generatedDir: ".solidgo" });
  });

  it("keeps options it was given", () => {
    expect(resolveOptions({ routesDir: "app/routes" })).toEqual({ routesDir: "app/routes", generatedDir: ".solidgo" });
  });
});

async function start(dir: string, plugin: ReturnType<typeof solidgo>): Promise<void> {
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    plugins: [plugin],
    server: { middlewareMode: true, ws: false },
  });
  try {
    await server.pluginContainer.buildStart({});
  } finally {
    await server.close();
  }
}

describe("solidgo buildStart", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const app = (...files: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), "solidgo-plugin-"));
    for (const file of files) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "export default () => null;\n");
    }
    root = dir;
    return dir;
  };

  it("scans the routes folder", async () => {
    const plugin = solidgo();
    expect(plugin.api?.routes()).toBeUndefined();
    await start(app("src/routes/page.tsx", "src/routes/(authed)/machines/[id]/page.tsx"), plugin);
    expect(plugin.api?.routes()?.routes.map((route) => route.path)).toEqual(["/", "/machines/{id}"]);
  });

  it("does nothing without a routes folder", async () => {
    const plugin = solidgo({ routesDir: "app/routes" });
    await start(app("src/routes/page.tsx"), plugin);
    expect(plugin.api?.routes()).toBeUndefined();
  });

  it("fails on a route conflict", async () => {
    const plugin = solidgo();
    await expect(start(app("src/routes/(a)/x/page.tsx", "src/routes/(b)/x/page.tsx"), plugin)).rejects.toThrow("match the same paths");
  });
});
