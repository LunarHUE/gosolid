import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, resolveConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import gosolidDefault, { resolveOptions, gosolid } from "./index.js";

async function proxyTargets(plugin: ReturnType<typeof gosolid>): Promise<string[]> {
  const server = await createServer({ root: tmpdir(), configFile: false, logLevel: "silent", plugins: [plugin], server: { middlewareMode: true, ws: false } });
  try {
    return Object.values(server.config.server.proxy ?? {}).flatMap((entry) => (typeof entry === "object" && typeof entry.target === "string" ? [entry.target] : []));
  } finally {
    await server.close();
  }
}

// Loads virtual modules from a dev server with gosolid(options) at dir.
const devServer = async (dir: string, options: Parameters<typeof gosolid>[0], check: (load: (env: "client" | "ssr", id: string) => Promise<string>, at: string) => Promise<void>) => {
  const server = await createServer({ root: dir, configFile: false, logLevel: "silent", plugins: [gosolid(options)], server: { middlewareMode: true, ws: false } });
  try {
    const load = async (env: "client" | "ssr", id: string): Promise<string> => {
      const loaded = await server.environments[env].pluginContainer.load(`\0${id}`);
      return typeof loaded === "string" ? loaded : (loaded?.code ?? "");
    };
    await check(load, server.config.root);
  } finally {
    await server.close();
  }
};

describe("gosolid", () => {
  it("returns a named pre plugin", () => {
    const plugin = gosolid();
    expect(plugin.name).toBe("lunarhue:gosolid");
    expect(plugin.enforce).toBe("pre");
    expect(gosolidDefault).toBe(gosolid);
  });

  it("fills in default options", () => {
    expect(gosolid().api).toMatchObject({ routesDir: "src/routes", generatedDir: ".gosolid" });
  });

  it("keeps options it was given", () => {
    expect(resolveOptions({ routesDir: "app/routes" })).toEqual({ routesDir: "app/routes", generatedDir: ".gosolid" });
  });

  it("proxies to the Go server in dev when go is set", async () => {
    vi.stubEnv("GOSOLID_GO_SERVER", "");
    try {
      expect(await proxyTargets(gosolid())).toEqual([]);
      expect(await proxyTargets(gosolid({ go: { gen: false } }))).toEqual(["http://127.0.0.1:8080"]);
      expect(await proxyTargets(gosolid({ go: { addr: ":9000" } }))).toEqual(["http://127.0.0.1:9000"]);
      expect(await proxyTargets(gosolid({ go: { external: "http://127.0.0.1:2345", gen: false } }))).toEqual(["http://127.0.0.1:2345"]);
      vi.stubEnv("GOSOLID_GO_SERVER", "127.0.0.1:4000");
      expect(await proxyTargets(gosolid())).toEqual(["http://127.0.0.1:4000"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

type DevServer = Awaited<ReturnType<typeof createServer>>;

async function start(dir: string, plugin: ReturnType<typeof gosolid>, then?: (server: DevServer) => void): Promise<void> {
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

describe("gosolid buildStart", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const app = (...files: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-plugin-"));
    for (const file of files) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "export default () => null;\n");
    }
    root = dir;
    return dir;
  };

  it("scans the routes folder", async () => {
    const plugin = gosolid();
    expect(plugin.api?.routes()).toBeUndefined();
    await start(app("src/routes/page.tsx", "src/routes/(authed)/machines/[id]/page.tsx"), plugin);
    expect(plugin.api?.routes()?.routes.map((route) => route.path)).toEqual(["/", "/machines/{id}"]);
  });

  it("does nothing without a routes folder", async () => {
    const plugin = gosolid({ routesDir: "app/routes" });
    const dir = app("src/routes/page.tsx");
    await start(dir, plugin);
    expect(plugin.api?.routes()).toBeUndefined();
    expect(existsSync(join(dir, ".gosolid"))).toBe(false);
  });

  it("writes route types", async () => {
    const dir = app("src/routes/page.tsx", "src/routes/(authed)/machines/[id]/page.tsx");
    await start(dir, gosolid());
    expect(readFileSync(join(dir, ".gosolid/routes.gen.d.ts"), "utf8")).toContain(`"/machines/[id]": {\n      params: { id: string };`);
    expect(existsSync(join(dir, ".gosolid/types/(authed)/machines/[id]/$types.d.ts"))).toBe(true);
  });

  it("writes route types again when a route is added or removed in dev", async () => {
    const dir = app("src/routes/page.tsx");
    const plugin = gosolid();
    await start(dir, plugin, (server) => {
      const page = join(dir, "src/routes/about/page.tsx");
      mkdirSync(dirname(page), { recursive: true });
      writeFileSync(page, "export default () => null;\n");
      server.watcher.emit("add", page);
      expect(readFileSync(join(dir, ".gosolid/routes.gen.d.ts"), "utf8")).toContain(`"/about"`);
      expect(existsSync(join(dir, ".gosolid/types/about/$types.d.ts"))).toBe(true);

      rmSync(dirname(page), { recursive: true });
      server.watcher.emit("unlinkDir", dirname(page));
      expect(readFileSync(join(dir, ".gosolid/routes.gen.d.ts"), "utf8")).not.toContain(`"/about"`);
      expect(existsSync(join(dir, ".gosolid/types/about"))).toBe(false);
      expect(plugin.api?.routes()?.routes.map((route) => route.id)).toEqual(["/"]);

      // A file outside the routes folder changes nothing.
      server.watcher.emit("add", join(dir, "src/other.ts"));
    });
  });

  it("builds with /_client/ as base when the app has routes, unless the config sets one", async () => {
    const dir = app("src/routes/page.tsx");
    const base = async (command: "build" | "serve", own?: string): Promise<string> =>
      (await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins: [gosolid()], ...(own === undefined ? {} : { base: own }) }, command)).base;
    expect(await base("build")).toBe("/_client/");
    expect(await base("serve")).toBe("/");
    expect(await base("build", "/static/")).toBe("/static/");
    rmSync(join(dir, "src/routes"), { recursive: true });
    expect(await base("build")).toBe("/");
  });

  it("serves the generated route table and entries in dev", async () => {
    await devServer(app("src/routes/layout.tsx", "src/routes/page.tsx"), undefined, async (load, at) => {
      expect(await load("client", "virtual:gosolid/routes")).toContain(`const m1 = () => import("${at}/src/routes/page.tsx");`);
      expect(await load("client", "virtual:gosolid/entry-client.tsx")).toContain("hydrateApp({ routes, hot: import.meta.hot });");
      const server = await load("ssr", "virtual:gosolid/entry-server.tsx");
      expect(server).toContain(`import * as layout from "${at}/src/routes/layout.tsx";`);
      expect(server).toContain("createServerEntry({ routes, assets, layout });");
    });
  });

  it("fails when src/root.tsx or src/app.tsx is left over", async () => {
    for (const legacy of ["src/root.tsx", "src/app.tsx"]) {
      await devServer(app("src/routes/page.tsx", legacy), undefined, async (load) => {
        await expect(load("client", "virtual:gosolid/entry-client.tsx")).rejects.toThrow(`gosolid[GS413]: ${legacy} is no longer read`);
        await expect(load("ssr", "virtual:gosolid/entry-server.tsx")).rejects.toThrow("GS413");
      });
    }
  });

  it("fails on unsafeHydrateDocument without a root layout", async () => {
    await devServer(app("src/routes/page.tsx"), { unsafeHydrateDocument: true }, async (load) => {
      await expect(load("client", "virtual:gosolid/entry-client.tsx")).rejects.toThrow("gosolid[GS414]");
    });
    await devServer(app("src/routes/layout.tsx", "src/routes/page.tsx"), { unsafeHydrateDocument: true }, async (load) => {
      expect(await load("client", "virtual:gosolid/entry-client.tsx")).toContain("unsafeHydrateDocument: true");
      expect(await load("ssr", "virtual:gosolid/entry-server.tsx")).toContain("unsafeHydrateDocument: true");
    });
  });

  it("reloads the browser when a route is added, and not for other files", async () => {
    const dir = app("src/routes/page.tsx");
    await start(dir, gosolid(), (server) => {
      const send = vi.spyOn(server.ws, "send");
      const page = join(dir, "src/routes/about/page.tsx");
      mkdirSync(dirname(page), { recursive: true });
      writeFileSync(page, "export default () => null;\n");
      server.watcher.emit("add", page);
      expect(send).toHaveBeenCalledWith({ type: "full-reload" });
      server.watcher.emit("add", join(dir, "src/routes/about/button.tsx"));
      // Each change also sends gosolid:source-changed; only the route makes a full reload.
      const reloads = send.mock.calls.filter((call: readonly unknown[]) => JSON.stringify(call[0]) === JSON.stringify({ type: "full-reload" }));
      expect(reloads).toHaveLength(1);
    });
  });

  it("fails on a route conflict", async () => {
    const plugin = gosolid();
    await expect(start(app("src/routes/(a)/x/page.tsx", "src/routes/(b)/x/page.tsx"), plugin)).rejects.toThrow("match the same paths");
  });
});
