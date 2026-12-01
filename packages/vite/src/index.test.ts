import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, resolveConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import solidgoDefault, { resolveOptions, solidgo } from "./index.js";

async function proxyTargets(plugin: ReturnType<typeof solidgo>): Promise<string[]> {
  const server = await createServer({ root: tmpdir(), configFile: false, logLevel: "silent", plugins: [plugin], server: { middlewareMode: true, ws: false } });
  try {
    return Object.values(server.config.server.proxy ?? {}).flatMap((entry) => (typeof entry === "object" && typeof entry.target === "string" ? [entry.target] : []));
  } finally {
    await server.close();
  }
}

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

  it("proxies to the Go server in dev when go is set", async () => {
    vi.stubEnv("SOLIDGO_GO_SERVER", "");
    try {
      expect(await proxyTargets(solidgo())).toEqual([]);
      expect(await proxyTargets(solidgo({ go: { gen: false } }))).toEqual(["http://127.0.0.1:8080"]);
      expect(await proxyTargets(solidgo({ go: { addr: ":9000" } }))).toEqual(["http://127.0.0.1:9000"]);
      expect(await proxyTargets(solidgo({ go: { external: "http://127.0.0.1:2345", gen: false } }))).toEqual(["http://127.0.0.1:2345"]);
      vi.stubEnv("SOLIDGO_GO_SERVER", "127.0.0.1:4000");
      expect(await proxyTargets(solidgo())).toEqual(["http://127.0.0.1:4000"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

type DevServer = Awaited<ReturnType<typeof createServer>>;

async function start(dir: string, plugin: ReturnType<typeof solidgo>, then?: (server: DevServer) => void): Promise<void> {
  const server = await createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    plugins: [plugin],
    server: { middlewareMode: true, ws: false },
  });
  try {
    await server.pluginContainer.buildStart({});
    then?.(server);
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
    const dir = app("src/routes/page.tsx");
    await start(dir, plugin);
    expect(plugin.api?.routes()).toBeUndefined();
    expect(existsSync(join(dir, ".solidgo"))).toBe(false);
  });

  it("writes route types", async () => {
    const dir = app("src/routes/page.tsx", "src/routes/(authed)/machines/[id]/page.tsx");
    await start(dir, solidgo());
    expect(readFileSync(join(dir, ".solidgo/routes.gen.d.ts"), "utf8")).toContain(`"/machines/[id]": { params: { id: string };`);
    expect(existsSync(join(dir, ".solidgo/types/(authed)/machines/[id]/$types.d.ts"))).toBe(true);
  });

  it("writes route types again when a route is added or removed in dev", async () => {
    const dir = app("src/routes/page.tsx");
    const plugin = solidgo();
    await start(dir, plugin, (server) => {
      const page = join(dir, "src/routes/about/page.tsx");
      mkdirSync(dirname(page), { recursive: true });
      writeFileSync(page, "export default () => null;\n");
      server.watcher.emit("add", page);
      expect(readFileSync(join(dir, ".solidgo/routes.gen.d.ts"), "utf8")).toContain(`"/about"`);
      expect(existsSync(join(dir, ".solidgo/types/about/$types.d.ts"))).toBe(true);

      rmSync(dirname(page), { recursive: true });
      server.watcher.emit("unlinkDir", dirname(page));
      expect(readFileSync(join(dir, ".solidgo/routes.gen.d.ts"), "utf8")).not.toContain(`"/about"`);
      expect(existsSync(join(dir, ".solidgo/types/about"))).toBe(false);
      expect(plugin.api?.routes()?.routes.map((route) => route.id)).toEqual(["/"]);

      // A file outside the routes folder changes nothing.
      server.watcher.emit("add", join(dir, "src/other.ts"));
    });
  });

  it("builds with /_client/ as base when the app has routes, unless the config sets one", async () => {
    const dir = app("src/routes/page.tsx");
    const base = async (command: "build" | "serve", own?: string): Promise<string> =>
      (await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins: [solidgo()], ...(own === undefined ? {} : { base: own }) }, command)).base;
    expect(await base("build")).toBe("/_client/");
    expect(await base("serve")).toBe("/");
    expect(await base("build", "/static/")).toBe("/static/");
    rmSync(join(dir, "src/routes"), { recursive: true });
    expect(await base("build")).toBe("/");
  });

  it("serves the generated route table and client entry in dev", async () => {
    const dir = app("src/routes/page.tsx", "src/app.tsx");
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", plugins: [solidgo()], server: { middlewareMode: true, ws: false } });
    try {
      const environment = server.environments.client;
      const load = async (id: string): Promise<string> => {
        const loaded = await environment.pluginContainer.load(`\0${id}`);
        return typeof loaded === "string" ? loaded : (loaded?.code ?? "");
      };
      const at = server.config.root;
      expect(await load("virtual:solidgo/routes")).toContain(`const m0 = () => import("${at}/src/routes/page.tsx");`);
      const entry = await load("virtual:solidgo/entry-client.tsx");
      expect(entry).toContain(`import App from "${at}/src/app.tsx";`);
      expect(entry).toContain("hydrateApp({ routes, app: App, hot: import.meta.hot });");
    } finally {
      await server.close();
    }
  });

  it("reloads the browser when a route is added, and not for other files", async () => {
    const dir = app("src/routes/page.tsx");
    await start(dir, solidgo(), (server) => {
      const send = vi.spyOn(server.ws, "send");
      const page = join(dir, "src/routes/about/page.tsx");
      mkdirSync(dirname(page), { recursive: true });
      writeFileSync(page, "export default () => null;\n");
      server.watcher.emit("add", page);
      expect(send).toHaveBeenCalledWith({ type: "full-reload" });
      server.watcher.emit("add", join(dir, "src/routes/about/button.tsx"));
      // Each change also sends solidgo:source-changed; only the route makes a full reload.
      const reloads = send.mock.calls.filter((call: readonly unknown[]) => JSON.stringify(call[0]) === JSON.stringify({ type: "full-reload" }));
      expect(reloads).toHaveLength(1);
    });
  });

  it("fails on a route conflict", async () => {
    const plugin = solidgo();
    await expect(start(app("src/routes/(a)/x/page.tsx", "src/routes/(b)/x/page.tsx"), plugin)).rejects.toThrow("match the same paths");
  });
});
