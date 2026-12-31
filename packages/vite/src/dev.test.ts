import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { Agent, createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { createBuilder, createServer, isRunnableDevEnvironment, resolveConfig, type InlineConfig, type Logger, type Plugin, type ViteDevServer } from "vite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_LOG_EVENT,
  codegenWatch,
  createCodegenRunner,
  DEV_CONSOLE_ID,
  DEV_STYLES_ID,
  devConsoleModule,
  devStylesModule,
  globToRegExp,
  GO_PROXY_TIMEOUT,
  devOptimizeDeps,
  goServerProxy,
  installDevEndpoints,
  keepsRevision,
  requestedRoutes,
  browserLogHandler,
  installDevConsole,
  installDevStyles,
  SERVER_RESTARTED_EVENT,
  SOURCE_CHANGED_EVENT,
  type DevConsoleEvent,
  type DevEndpoints,
  type DevConsoleScope,
  type DevStylesDocument,
  type DevStylesElement,
  type DevStylesObserver,
  type RunCommand,
} from "./dev.js";
import { gosolid, type GoSolidPluginOptions, type RouteManifest } from "./index.js";

interface Running {
  readonly dir: string;
  readonly server: ViteDevServer;
  readonly url: (path: string) => string;
}

function write(dir: string, file: string, content: string): string {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}

const page = (role: string): string => `export const route = { meta: { auth: { role: ${JSON.stringify(role)} } } };\nexport default () => null;\n`;
const mark = (name: string): string => `export default () => ${JSON.stringify(name)};\n`;
const entry = (text: string): string => `Object.assign(globalThis, { render: () => ${JSON.stringify(text)} });\n`;

// The assets the dev server bundle hands createServerEntry.
const devBundleAssets = async (app: Running): Promise<{ css: string[]; routes: Record<string, { css: string[] }> }> => {
  const res = await fetch(app.url("/__gosolid/ssr.js"));
  const code = await res.text();
  if (res.status !== 200) throw new Error(code);
  const scope: { assets?: { css: string[]; routes: Record<string, { css: string[] }> } } = {};
  runInNewContext(code, scope);
  if (scope.assets === undefined) throw new Error("the bundle set no assets");
  return scope.assets;
};
const styledEntry = [
  `import assets from "virtual:gosolid/assets";`,
  `import { routes } from "virtual:gosolid/routes";`,
  `import "./root.css";`,
  `import "./app.ts";`,
  `globalThis.assets = assets;`,
  `globalThis.routes = routes;`,
  "",
].join("\n");

describe("dev endpoints", () => {
  const cleanup: (() => Promise<void> | void)[] = [];
  afterEach(async () => {
    // Close in the reverse order of opening.
    let step = cleanup.pop();
    while (step !== undefined) {
      await step();
      step = cleanup.pop();
    }
  });

  const start = async (files: Record<string, string>, options: GoSolidPluginOptions = {}, config: InlineConfig = {}): Promise<Running> => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-dev-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const [file, content] of Object.entries(files)) write(dir, file, content);
    const server = await createServer({
      root: dir,
      ...("vite.config.mjs" in files ? {} : { configFile: false }),
      logLevel: "silent",
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", ...options })],
      server: { middlewareMode: true, ws: false },
      ...config,
    });
    cleanup.push(() => server.close());
    const http: Server = createHttpServer(server.middlewares);
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => http.close(() => done())));
    const address = http.address();
    if (address === null || typeof address === "string") throw new Error("the test server has no port");
    const { port } = address;
    return { dir, server, url: (path) => `http://127.0.0.1:${port}${path}` };
  };

  it("serves routes.json with a revision, and 304 while it holds", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    const first = await fetch(app.url("/__gosolid/routes.json"));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const etag = first.headers.get("etag");
    expect(etag).toBe(`"${first.headers.get("x-gosolid-ssr-rev")}"`);
    expect(await first.json()).toMatchObject({ version: 1, routes: [{ id: "/", meta: { auth: { role: "admin" } } }] });

    const again = await fetch(app.url("/__gosolid/routes.json"), { headers: { "If-None-Match": etag ?? "" } });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);

    // A change to a route makes a new revision with the new meta.
    const file = write(app.dir, "src/routes/page.ts", page("owner"));
    app.server.watcher.emit("change", file);
    await vi.waitFor(async () => {
      const next = await fetch(app.url("/__gosolid/routes.json"), { headers: { "If-None-Match": etag ?? "" } });
      expect(next.status).toBe(200);
      expect(next.headers.get("etag")).not.toBe(etag);
      expect(await next.json()).toMatchObject({ routes: [{ meta: { auth: { role: "owner" } } }] });
    });
  });

  it("writes and removes the types of *.client.tsx components as they come and go, without a new revision", async () => {
    const app = await start({ "src/routes/page.ts": page("admin"), "src/Chart.client.tsx": "export default () => null;\n" });
    const res = await fetch(app.url("/__gosolid/routes.json"));
    await res.body?.cancel();
    const types = (name: string): string => join(app.dir, `src/${name}.d.client.ts`);
    expect(existsSync(types("Chart"))).toBe(true);
    app.server.watcher.emit("add", write(app.dir, "src/Map.client.tsx", "export default () => null;\n"));
    expect(existsSync(types("Map"))).toBe(true);
    rmSync(join(app.dir, "src/Map.client.tsx"));
    app.server.watcher.emit("unlink", join(app.dir, "src/Map.client.tsx"));
    expect(existsSync(types("Map"))).toBe(false);
    expect(keepsRevision("add", types("Map"))).toBe(true);
    expect(keepsRevision("unlink", types("Map"))).toBe(true);
  });

  it("serves the boundary for a *.client.tsx import, and explains one it can't make", async () => {
    const app = await start({
      "src/Chart.client.tsx": `export const helper = 1;\nexport default () => window.innerWidth;\n`,
      "src/view.ts": `import Chart from "./Chart.client";\nexport const view = Chart;\n`,
      "src/bad.ts": `import { helper } from "./Chart.client";\nexport const view = helper;\n`,
      "src/entry-server.ts": entry("ok"),
    });
    const { client, ssr } = app.server.environments;
    if (ssr === undefined || !isRunnableDevEnvironment(ssr)) throw new Error("the ssr environment can't run modules");
    await expect(ssr.runner.import("/src/bad.ts")).rejects.toThrow(/GS101.*src\/Chart\.client\.tsx from src\/bad\.ts.*Only a default import/);
    const view = await client?.transformRequest("/src/view.ts");
    const shared = /\/@id\/__x00__(virtual:gosolid\/client-component[^"]+)/.exec(view?.code ?? "")?.[1] ?? "";
    expect(shared).not.toBe("");
    // The boundary imports clientOnly, and @lunarhue/gosolid isn't installed in the temp folder.
    await expect(client?.transformRequest(shared)).rejects.toThrow('Failed to resolve import "@lunarhue/gosolid"');
  });

  it("lists a route added while the server runs", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    await fetch(app.url("/__gosolid/routes.json"));
    app.server.watcher.emit("add", write(app.dir, "src/routes/about/page.ts", "export default () => null;\n"));
    expect(await (await fetch(app.url("/__gosolid/routes.json"))).json()).toMatchObject({ routes: [{ id: "/" }, { id: "/about" }] });
  });

  it("answers 404 for ssr.js without a server entry or a routes folder", async () => {
    const app = await start({ "src/other.ts": "export const x = 1;\n" });
    const res = await fetch(app.url("/__gosolid/ssr.js"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({ error: "gosolid[GS406]: there is no server entry at src/entry-server.ts. Create it, or set ssrEntry in gosolid()." });
  });

  it("bundles ssr.js and builds it again after a change", async () => {
    const app = await start({ "src/routes/page.ts": page("admin"), "src/entry-server.ts": entry("first") });
    const first = await fetch(app.url("/__gosolid/ssr.js"));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    const code = await first.text();
    expect(code).toMatch(/^\(function\(\)/);
    expect(code).toContain(`"first"`);
    const etag = first.headers.get("etag") ?? "";
    expect((await fetch(app.url("/__gosolid/ssr.js"), { headers: { "If-None-Match": etag } })).status).toBe(304);

    app.server.watcher.emit("change", write(app.dir, "src/entry-server.ts", entry("second")));
    const next = await fetch(app.url("/__gosolid/ssr.js"), { headers: { "If-None-Match": etag } });
    expect(next.status).toBe(200);
    expect(Number(next.headers.get("x-gosolid-ssr-rev")?.split("-")[1])).toBeGreaterThan(Number(etag.slice(1, -1).split("-")[1]));
    expect(await next.text()).toContain(`"second"`);
  });

  it("links the stylesheets the dev server bundle imports, from the first request", async () => {
    const app = await start({
      "src/entry-server.ts": styledEntry,
      "src/root.css": "html { color: red; }\n",
      "src/app.ts": `import "./app.css";\nimport "./inline.css?inline";\nimport raw from "./raw.css?raw";\nexport default raw;\n`,
      "src/app.css": "body { margin: 0; }\n",
      "src/inline.css": ".inline { color: blue; }\n",
      "src/raw.css": ".raw { color: blue; }\n",
      "src/routes/page.ts": `import "./home.css";\nexport default () => null;\n`,
      "src/routes/home.css": ".home { color: green; }\n",
      "src/routes/about/page.ts": `import "../../app.css";\nexport default () => null;\n`,
    });
    const assets = await devBundleAssets(app);
    expect(assets.css).toEqual(["/src/app.css?direct"]);
    expect(assets.routes).toEqual({ "/": { css: ["/src/routes/home.css?direct"], modulepreload: [] } });

    // A stylesheet import added while the server runs is linked on the next bundle.
    write(app.dir, "src/routes/about/about.css", ".about { color: red; }\n");
    app.server.watcher.emit("change", write(app.dir, "src/routes/about/page.ts", `import "./about.css";\nexport default () => null;\n`));
    expect((await devBundleAssets(app)).routes["/about"]).toEqual({ css: ["/src/routes/about/about.css?direct"], modulepreload: [] });

    // And one removed is gone.
    app.server.watcher.emit("change", write(app.dir, "src/app.ts", `export default "";\n`));
    expect((await devBundleAssets(app)).css).toEqual([]);
  });

  it("bundles only the routes ?route= names, with their layouts, error modules and the not-found route", async () => {
    const app = await start({
      "src/entry-server.ts": styledEntry,
      "src/root.css": "html { color: red; }\n",
      "src/app.ts": `export default "";\n`,
      "src/routes/layout.ts": mark("ROOT_LAYOUT"),
      "src/routes/error.ts": mark("ROOT_ERROR"),
      "src/routes/not-found.ts": mark("NOT_FOUND_PAGE"),
      "src/routes/a/layout.ts": mark("A_LAYOUT"),
      "src/routes/a/error.ts": mark("A_ERROR"),
      "src/routes/a/page.ts": `import "./a.css";\n${mark("A_PAGE")}`,
      "src/routes/a/a.css": ".a { color: red; }\n",
      "src/routes/b/page.ts": `import "./b.css";\n${mark("B_PAGE")}`,
      "src/routes/b/b.css": ".b { color: red; }\n",
    });
    const bundle = async (query: string): Promise<{ code: string; routes: string[]; css: string[]; paths: string[] | undefined }> => {
      const res = await fetch(app.url(`/__gosolid/ssr.js${query}`));
      const code = await res.text();
      if (res.status !== 200) throw new Error(code);
      const scope: { routes?: { id: string }[]; assets?: { routes: Record<string, unknown> } } = {};
      runInNewContext(code, scope);
      const known: unknown = Reflect.get(scope.routes ?? [], Symbol.for("gosolid.routePaths"));
      const paths = Array.isArray(known) ? known.map((route: { readonly path: string }) => route.path) : undefined;
      return { code, routes: (scope.routes ?? []).map((route) => route.id), css: Object.keys(scope.assets?.routes ?? {}), paths };
    };

    const a = await bundle("?route=%2Fa");
    expect(a.routes).toEqual(["/a", "not-found"]);
    for (const name of ["ROOT_LAYOUT", "ROOT_ERROR", "NOT_FOUND_PAGE", "A_LAYOUT", "A_ERROR", "A_PAGE"]) expect(a.code).toContain(name);
    expect(a.code).not.toContain("B_PAGE");
    expect(a.css).toEqual(["/a"]);
    // For the trailing-slash policy, it knows the paths of the routes it leaves out.
    expect(a.paths).toEqual(["/a", "/b", "/_not-found"]);

    // A path no route matches builds the not-found route alone, and so does an id no route has.
    for (const query of ["?route=not-found", "?route=%2Fgone"]) {
      const missing = await bundle(query);
      expect(missing.routes).toEqual(["not-found"]);
      expect(missing.code).toContain("NOT_FOUND_PAGE");
      expect(missing.code).not.toContain("A_PAGE");
      expect(missing.code).not.toContain("B_PAGE");
    }

    // Several views ask for several routes; no ?route= still bundles every route.
    expect((await bundle("?route=%2Fb&route=%2Fa")).routes).toEqual(["/a", "/b", "not-found"]);
    const full = await bundle("");
    expect(full.routes).toEqual(["/a", "/b", "not-found"]);
    expect(full.paths).toBeUndefined();
    expect(full.css).toEqual(["/a", "/b"]);
  });

  it("makes a new revision for a stylesheet a per-route bundle inlines", async () => {
    const app = await start({
      "src/entry-server.ts": `import { routes } from "virtual:gosolid/routes";\nglobalThis.routes = routes;\n`,
      "src/routes/a/page.ts": `import text from "./inline.css?inline";\nexport default () => text;\n`,
      "src/routes/a/inline.css": ".a { color: red; }\n",
      "src/routes/b/page.ts": `import "./linked.css";\nexport default () => null;\n`,
      "src/routes/b/linked.css": ".b { color: red; }\n",
    });
    // Built for /b, then /a: the second build doesn't forget what the first inlined, nor the other way round.
    await (await fetch(app.url("/__gosolid/ssr.js?route=%2Fb"))).text();
    const first = await fetch(app.url("/__gosolid/ssr.js?route=%2Fa"));
    expect(await first.text()).toContain("color:red");
    await (await fetch(app.url("/__gosolid/ssr.js?route=%2Fb"))).text();
    const rev = first.headers.get("x-gosolid-ssr-rev");
    app.server.watcher.emit("change", write(app.dir, "src/routes/b/linked.css", ".b { color: blue; }\n"));
    expect((await fetch(app.url("/__gosolid/routes.json"))).headers.get("x-gosolid-ssr-rev")).toBe(rev);
    app.server.watcher.emit("change", write(app.dir, "src/routes/a/inline.css", ".a { color: green; }\n"));
    const next = await fetch(app.url("/__gosolid/ssr.js?route=%2Fa"));
    expect(next.headers.get("x-gosolid-ssr-rev")).not.toBe(rev);
    expect(await next.text()).toContain("color:green");
  });

  it("fails routes.json when a route statically imports a *.client module", async () => {
    const app = await start({
      "src/routes/widget.client.ts": `export default () => window.location.href;\n`,
      "src/routes/page.ts": `import widget from "./widget.client";\nexport default () => widget;\n`,
    });
    const res = await fetch(app.url("/__gosolid/routes.json"));
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.text()).toContain("the server bundle imports the browser-only module src/routes/widget.client.ts from src/routes/page.ts");
  });

  it("lets a route import a *.client module dynamically, and never reads page.client", async () => {
    const app = await start({
      "src/routes/widget.client.ts": `export default () => window.location.href;\n`,
      "src/routes/layout.ts": `export const route = { meta: { auth: { role: "user" } } };\nexport const load = () => import("./widget.client");\nexport default () => null;\n`,
      "src/routes/term/page.client.ts": `throw new Error("page.client ran on the server");\n`,
    });
    const res = await fetch(app.url("/__gosolid/routes.json"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ routes: [{ id: "/term", meta: { auth: { role: "user" } } }] });
  });

  it("fails a browser module that imports a *.server module", async () => {
    const app = await start({
      "src/routes/page.ts": page("admin"),
      "src/db.server.ts": `export const secret = "SECRET";\n`,
      "src/entry-client.ts": `import { secret } from "./db.server";\nconsole.log(secret);\n`,
    });
    const client = app.server.environments.client;
    if (client === undefined) throw new Error("no client environment");
    await expect(client.transformRequest("/src/entry-client.ts")).rejects.toThrow(
      "the browser build imports the server-only module src/db.server.ts from src/entry-client.ts",
    );
  });

  it("ignores changes to generated types", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    const send = vi.spyOn(app.server.ws, "send");
    const rev = (await fetch(app.url("/__gosolid/routes.json"))).headers.get("x-gosolid-ssr-rev");
    app.server.watcher.emit("change", join(app.dir, ".gosolid/routes.gen.d.ts"));
    expect((await fetch(app.url("/__gosolid/routes.json"))).headers.get("x-gosolid-ssr-rev")).toBe(rev);
    expect(send).not.toHaveBeenCalled();
  });

  it("keeps the revision for edits that can't change the server bundle", async () => {
    const app = await start({
      "src/routes/page.tsx": `import "./home.css";\nexport default () => null;\n`,
      "src/routes/home.css": ".home { color: green; }\n",
      "src/routes/widget.client.tsx": "export default () => null;\n",
      "main.go": "package main\n",
      "go.mod": "module app\n",
      "go.sum": "",
    });
    const send = vi.spyOn(app.server.ws, "send");
    const revOf = async (): Promise<string | null> => (await fetch(app.url("/__gosolid/routes.json"))).headers.get("x-gosolid-ssr-rev");
    const rev = await revOf();
    for (const [file, content] of [
      ["main.go", "package main\n\nfunc main() {}\n"],
      ["go.mod", "module app\n\ngo 1.24\n"],
      ["go.sum", "x v1.0.0 h1:abc=\n"],
      ["src/routes/home.css", ".home { color: red; }\n"],
      ["src/routes/widget.client.tsx", "export default () => 1;\n"],
    ] as const) {
      app.server.watcher.emit("change", write(app.dir, file, content));
    }
    app.server.watcher.emit("add", write(app.dir, "server.go", "package main\n"));
    expect(await revOf()).toBe(rev);
    expect(send).not.toHaveBeenCalled();

    // A route or component edit still makes a new revision.
    app.server.watcher.emit("change", write(app.dir, "src/routes/page.tsx", `import "./home.css";\nexport default () => 1;\n`));
    expect(await revOf()).not.toBe(rev);
    expect(send).toHaveBeenCalledWith({ type: "custom", event: SOURCE_CHANGED_EVENT, data: { file: "src/routes/page.tsx" } });
  });

  it("makes a new revision for a stylesheet the server bundle inlines", async () => {
    const app = await start({
      "src/entry-server.ts": `import text from "./inline.css?inline";\nimport "./linked.css";\nglobalThis.text = text;\n`,
      "src/inline.css": ".a { color: red; }\n",
      "src/linked.css": ".b { color: red; }\n",
    });
    const first = await fetch(app.url("/__gosolid/ssr.js"));
    expect(await first.text()).toContain("color:red");
    const rev = first.headers.get("x-gosolid-ssr-rev");
    app.server.watcher.emit("change", write(app.dir, "src/linked.css", ".b { color: blue; }\n"));
    expect((await fetch(app.url("/__gosolid/ssr.js"))).headers.get("x-gosolid-ssr-rev")).toBe(rev);
    app.server.watcher.emit("change", write(app.dir, "src/inline.css", ".a { color: green; }\n"));
    const next = await fetch(app.url("/__gosolid/ssr.js"));
    expect(next.headers.get("x-gosolid-ssr-rev")).not.toBe(rev);
    expect(await next.text()).toContain("color:green");
  });

  // Endpoints over a mock manifest and bundler, on a listening server.
  const mockEndpoints = async (
    bundle: (routes?: readonly string[]) => Promise<string>,
  ): Promise<{ endpoints: DevEndpoints; manifest: ReturnType<typeof vi.fn<() => Promise<RouteManifest>>>; url: (path: string) => string }> => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-dev-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    write(dir, "src/entry-server.ts", entry("first"));
    const manifest = vi.fn<() => Promise<RouteManifest>>(() => Promise.resolve({ version: 1, routes: [] }));
    let installed: DevEndpoints | undefined;
    const plugin: Plugin = {
      name: "endpoints",
      configureServer(dev) {
        installed = installDevEndpoints(dev, { ssrEntry: "src/entry-server.ts", ignore: [], manifest, bundle, prebuild: true });
      },
    };
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin], server: { middlewareMode: true, ws: false } });
    cleanup.push(() => server.close());
    if (installed === undefined) throw new Error("the plugin didn't run");
    const http: Server = createHttpServer(server.middlewares);
    await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => http.close(() => done())));
    const address = http.address();
    if (address === null || typeof address === "string") throw new Error("the test server has no port");
    return { endpoints: installed, manifest, url: (path) => `http://127.0.0.1:${address.port}${path}` };
  };

  it("builds routes.json ahead of the first request with prebuild, and ssr.js only once asked", async () => {
    const bundle = vi.fn<(routes?: readonly string[]) => Promise<string>>(() => Promise.resolve("ssr"));
    const { endpoints, manifest, url } = await mockEndpoints(bundle);
    endpoints.warm();
    endpoints.warm();
    expect(manifest).toHaveBeenCalledTimes(1);

    // A failed early build is not kept: the next request tries again.
    endpoints.invalidate();
    manifest.mockRejectedValueOnce(new Error("syntax error"));
    endpoints.warm();
    expect(manifest).toHaveBeenCalledTimes(2);
    await new Promise((done) => setTimeout(done, 0));
    expect((await fetch(url("/__gosolid/routes.json"))).status).toBe(200);
    expect(manifest).toHaveBeenCalledTimes(3);

    // Neither warm nor a new routes.json builds ssr.js: only Go's request says which routes it needs.
    endpoints.invalidate();
    expect((await fetch(url("/__gosolid/routes.json"))).status).toBe(200);
    expect(bundle).not.toHaveBeenCalled();
    expect(await (await fetch(url("/__gosolid/ssr.js?route=%2Fa"))).text()).toBe("ssr");
    expect(bundle).toHaveBeenCalledWith(["/a"]);
  });

  it("builds each set of routes once per revision, sharing a build in progress", async () => {
    const pending: (() => void)[] = [];
    const bundle = vi.fn<(routes?: readonly string[]) => Promise<string>>(
      (routes) =>
        new Promise((done) => {
          pending.push(() => done(`ssr:${JSON.stringify(routes ?? null)}`));
        }),
    );
    const { endpoints, url } = await mockEndpoints(bundle);
    const text = async (path: string): Promise<string> => (await fetch(url(path))).text();

    // Two requests for the same routes, in any order, share one build; other routes build on their own.
    const same = [text("/__gosolid/ssr.js?route=%2Fb&route=%2Fa"), text("/__gosolid/ssr.js?route=%2Fa&route=%2Fb&route=%2Fa")];
    const other = text("/__gosolid/ssr.js?route=not-found");
    const all = text("/__gosolid/ssr.js");
    await vi.waitFor(() => expect(bundle).toHaveBeenCalledTimes(3));
    for (const done of pending.splice(0)) done();
    expect(await Promise.all(same)).toEqual(['ssr:["/a","/b"]', 'ssr:["/a","/b"]']);
    expect(await other).toBe('ssr:["not-found"]');
    expect(await all).toBe("ssr:null");
    expect(bundle.mock.calls).toEqual([[["/a", "/b"]], [["not-found"]], [undefined]]);

    // Cached until the revision changes.
    expect(await text("/__gosolid/ssr.js?route=%2Fa&route=%2Fb")).toBe('ssr:["/a","/b"]');
    expect(bundle).toHaveBeenCalledTimes(3);
    endpoints.invalidate();
    const again = text("/__gosolid/ssr.js?route=%2Fa&route=%2Fb");
    await vi.waitFor(() => expect(bundle).toHaveBeenCalledTimes(4));
    for (const done of pending.splice(0)) done();
    expect(await again).toBe('ssr:["/a","/b"]');
  });

  it("broadcasts gosolid:source-changed when a source file changes", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    const send = vi.spyOn(app.server.ws, "send");
    app.server.watcher.emit("change", write(app.dir, "src/routes/page.ts", page("owner")));
    expect(send).toHaveBeenCalledWith({ type: "custom", event: SOURCE_CHANGED_EVENT, data: { file: "src/routes/page.ts" } });
  });

  it("broadcasts gosolid:server-restarted on server-ready", async () => {
    const app = await start({});
    const send = vi.spyOn(app.server.ws, "send");
    const res = await fetch(app.url("/__gosolid/server-ready"), { method: "POST" });
    expect(res.status).toBe(204);
    expect(send).toHaveBeenCalledWith({ type: "custom", event: SERVER_RESTARTED_EVENT, data: { timestamp: expect.any(Number) } });

    const wrong = await fetch(app.url("/__gosolid/server-ready"));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("POST");
  });

  it("passes other paths on to Vite", async () => {
    const app = await start({ "hello.txt": "hi" });
    expect(await (await fetch(app.url("/hello.txt"))).text()).toBe("hi");
  });

  it("proxies everything but Vite's own paths to an external Go server", async () => {
    const seen: string[] = [];
    const go: Server = createHttpServer((req, res) => {
      seen.push(`${req.method ?? ""} ${req.url ?? ""} host=${req.headers.host ?? ""}`);
      res.writeHead(req.url === "/private" ? 302 : 200, { "content-type": "text/plain", location: "/login" });
      res.end(`go ${req.url ?? ""}`);
    });
    await new Promise<void>((done) => go.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => go.close(() => done())));
    const address = go.address();
    if (address === null || typeof address === "string") throw new Error("the Go stub has no port");
    const app = await start({ "src/routes/page.ts": page("admin"), "src/entry-client.ts": "export {};\n" }, { go: { external: `127.0.0.1:${address.port}`, gen: false } });
    const vitePort = new URL(app.url("/")).host;

    for (const path of ["/", "/machines/m1?status=up", "/_data/machines"]) {
      const res = await fetch(app.url(path));
      expect(await res.text()).toBe(`go ${path}`);
    }
    const posted = await fetch(app.url("/login"), { method: "POST", body: "user=ada" });
    expect(await posted.text()).toBe("go /login");
    const redirected = await fetch(app.url("/private"), { redirect: "manual" });
    expect([redirected.status, redirected.headers.get("location")]).toEqual([302, "/login"]);
    expect(seen).toContain(`GET / host=${vitePort}`);

    // Vite's own paths never reach Go.
    seen.length = 0;
    expect((await fetch(app.url("/__gosolid/routes.json"))).status).toBe(200);
    expect((await fetch(app.url("/src/entry-client.ts"))).status).toBe(200);
    expect(seen).toEqual([]);
  });

  it("serves the modules the app imports from any folder, and leaves the rest to Go", async () => {
    const go: Server = createHttpServer((_req, res) => res.end("Go stub"));
    await new Promise<void>((done) => go.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => go.close(() => done())));
    const address = go.address();
    if (address === null || typeof address === "string") throw new Error("the Go stub has no port");
    const app = await start(
      {
        "routes/page.ts": `import items from "../data/items.json";\nimport { helper } from "../lib/helper.ts";\nexport default () => [items, helper];\n`,
        "data/items.json": `["item"]\n`,
        "data/private.json": `["private"]\n`,
        "lib/helper.ts": `export const helper = 1;\n`,
        "styles/app.css": "body { color: red; }\n",
        "web/entry.ts": `import "virtual:gosolid/routes";\n`,
      },
      { routesDir: "routes", clientEntry: "web/entry.ts", go: { external: `127.0.0.1:${address.port}`, gen: false } },
    );
    const text = async (path: string, headers: Record<string, string> = {}): Promise<string> => (await fetch(app.url(path), { headers })).text();
    const asksVite = async (path: string): Promise<number> => (await fetch(app.url(`/__gosolid/serves?url=${encodeURIComponent(path)}`))).status;

    // The page loads the entry and its stylesheets before anything imports them.
    expect(await text("/web/entry.ts")).toContain("virtual:gosolid/routes");
    expect(await text("/styles/app.css?direct")).toContain("color: red");
    // Then each module names the next.
    await text("/@id/__x00__virtual:gosolid/routes");
    expect(await text("/routes/page.ts")).toContain("/lib/helper.ts");
    expect(await text("/lib/helper.ts")).toContain("helper = 1");
    expect(await text("/data/items.json?import")).toContain("export default");
    expect(await asksVite("/lib/helper.ts")).toBe(204);

    const opened = { "sec-fetch-dest": "document" };
    expect(await text("/lib/helper.ts", opened)).toBe("Go stub");
    for (const path of ["/data/private.json", "/data/report", "/data", "/lib/gone.ts?import", "/%2e%2e/%2e%2e/etc/hosts?import", "/%00.ts?import", "/%"]) {
      expect(await text(path)).toBe("Go stub");
      expect(await asksVite(path)).toBe(404);
    }
    const posted = await fetch(app.url("/lib/helper.ts"), { method: "POST" });
    expect(await posted.text()).toBe("Go stub");
  });

  const goStub = async (): Promise<string> => {
    const go: Server = createHttpServer((_req, res) => res.end("Go stub"));
    await new Promise<void>((done) => go.listen(0, "127.0.0.1", done));
    cleanup.push(() => new Promise<void>((done) => go.close(() => done())));
    const address = go.address();
    if (address === null || typeof address === "string") throw new Error("the Go stub has no port");
    return `127.0.0.1:${address.port}`;
  };

  it.each(["/", "/_client/"])("sends public/ files to Go, and serves the ones Go asks for, with base %s", async (base) => {
    const app = await start({ "public/a b.txt": "shared", "public/logo.png": "logo", "secret.txt": "secret" }, { go: { external: await goStub(), gen: false } }, { base });
    const text = async (path: string): Promise<string> => (await fetch(app.url(path))).text();
    const has = async (path: string): Promise<number> => (await fetch(app.url(`/__gosolid/serves?public=${encodeURIComponent(path)}`))).status;

    expect(await text("/a%20b.txt")).toBe("Go stub");
    expect(await has("/a%20b.txt")).toBe(204);
    expect(await text("/__gosolid/public/a%20b.txt")).toBe("shared");
    for (const path of ["/", "/a%20b.txt/", "/gone.txt", "/secret.txt", "/../secret.txt", "/%2e%2e/secret.txt", "/%", "/%00"]) expect(await has(path)).toBe(404);
    for (const path of ["gone.txt", "secret.txt", "%2e%2e%2fsecret.txt"]) expect((await fetch(app.url(`/__gosolid/public/${path}`))).status).toBe(404);
    // An import of one is a module, which only Vite can serve.
    expect(await text(`${base}logo.png?import`)).toContain("export default");
    // Go's error page loads this without the base.
    expect(await text("/@vite/client")).toContain("ErrorOverlay");
  });

  it.each(["/", "/_client/"])("serves public/ files with a literal % or # in their name, with base %s", async (base) => {
    const names = ["sale-50%.txt", "a%zz.txt", "pct-%41.txt", "100%25.txt", "h#q.txt", "d%#/a?.txt"];
    const app = await start(
      { ...Object.fromEntries(names.map((name) => [`public/${name}`, name])), "public/.env#": "secret", "public/.d#/a.txt": "secret", "public/b\\#.txt": "secret", "secret#.txt": "secret" },
      { go: { external: await goStub(), gen: false } },
      { base, server: { middlewareMode: true, ws: false, headers: { "x-dev": "1" } } },
    );
    const get = async (path: string, method = "GET"): Promise<Response> => fetch(app.url(`/__gosolid/public/${path}`), { method });

    for (const name of names) {
      const path = name.split("/").map(encodeURIComponent).join("/");
      expect((await fetch(app.url(`/__gosolid/serves?public=${encodeURIComponent(`/${path}`)}`))).status).toBe(204);
      const res = await get(path);
      expect([name, res.status, await res.text()]).toEqual([name, 200, name]);
      expect(res.headers.get("x-dev")).toBe("1");
    }
    const head = await get("h%23q.txt", "HEAD");
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, "7", ""]);
    for (const path of [".env%23", ".d%23/a.txt", "b%5C%23.txt", "%2e%2e%2fsecret%23.txt", "x%23/%2e%2e%2f%2e%2e%2fsecret%23.txt", "gone%23.txt", "d%25%23"]) {
      expect([path, (await get(path)).status]).toEqual([path, 404]);
    }
  });

  it.each([undefined, "/_client/"])("gives ssr.js the URLs the browser's own modules have, with base %s", async (base) => {
    const pad = "x".repeat(5000);
    const app = await start(
      {
        "src/entry-server.ts": `import assets from "virtual:gosolid/assets";
import big from "./big.png";
import small from "./small.png";
import inlined from "./small.svg";
import shared from "/logo.png";
import url from "./print.css?url";
import raw from "./small.svg?raw";
globalThis.result = { entry: assets.entry, scripts: assets.scripts, big, small, inlined, shared, url, raw };
`,
        "src/entry-client.ts": "export {};\n",
        "src/big.png": pad,
        "src/small.png": "x",
        "src/small.svg": "<svg/>",
        "src/print.css": "p { color: red; }",
        "public/logo.png": pad,
        // ssr.js is built, but for the dev server, so a base for builds isn't its own.
        ...(base === undefined ? { "vite.config.mjs": `export default ({ command }) => (command === "build" ? { base: "/cdn/" } : {});\n` } : {}),
      },
      { clientEntry: "src/entry-client.ts" },
      base === undefined ? {} : { base },
    );
    const scope: { result?: Record<string, unknown> } = {};
    runInNewContext(await (await fetch(app.url("/__gosolid/ssr.js"))).text(), scope);
    const prefix = base ?? "/";
    expect(scope.result).toEqual({
      entry: `${prefix}src/entry-client.ts`,
      scripts: [`${prefix}@vite/client`],
      big: `${prefix}src/big.png`,
      small: `${prefix}src/small.png`,
      inlined: "data:image/svg+xml,%3csvg/%3e",
      shared: `${prefix}logo.png`,
      url: `${prefix}src/print.css`,
      raw: "<svg/>",
    });
  });

  it("serves an image only ssr.js has loaded so far, and public/ files that have no other URL in dev", async () => {
    const app = await start(
      {
        "src/entry-server.ts": `import a from "../images/a.png";\nimport b from "/assets/b.png";\nimport c from "/c.png";\nglobalThis.urls = [a, b, c];\n`,
        "images/a.png": "a",
        "images/other.png": "other",
        "public/assets/b.png": "b",
        "public/assets/other.png": "other",
        "public/c.png": "c",
      },
      { go: { external: await goStub(), gen: false } },
    );
    const text = async (path: string): Promise<string> => (await fetch(app.url(path))).text();
    expect(await text("/images/a.png")).toBe("Go stub");
    await text("/__gosolid/ssr.js");
    expect(await text("/images/a.png")).toBe("a");
    expect(await text("/assets/b.png")).toBe("b");
    for (const path of ["/images/other.png", "/assets/other.png", "/c.png"]) expect(await text(path)).toBe("Go stub");
  });

  it("leaves the error overlay's open-in-editor request to Vite", async () => {
    const app = await start({}, { go: { external: await goStub(), gen: false } });
    // Without a file Vite refuses, so no editor opens.
    const res = await fetch(app.url("/__open-in-editor"));
    expect(res.status).toBe(500);
    expect(await res.text()).toContain(`required query param "file" is missing`);
    expect(await (await fetch(app.url("/open-in-editor"))).text()).toBe("Go stub");
    // Go asks before it forwards the request, and only about this exact path.
    const asksVite = async (path: string): Promise<number> => (await fetch(app.url(`/__gosolid/serves?url=${encodeURIComponent(path)}`))).status;
    expect(await asksVite("/__open-in-editor")).toBe(204);
    for (const path of ["/__open-in-editorial", "/__open-in-editor/x", "/api/__open-in-editor"]) expect(await asksVite(path)).toBe(404);
  });

  it("matches the Go dev proxy's split of paths", () => {
    const [pattern] = Object.keys(goServerProxy("http://go"));
    const go = new RegExp(pattern ?? "");
    const toGo = ["/", "/login", "/_data/x", "/srcfoo", "/api/v1", "/__open-in-editorial", "/__open-in-editor/x", "/api/__open-in-editor"];
    const toVite = ["/@vite/client", "/@fs/x.ts", "/@id/__x00__v", "/src/a.tsx", "/node_modules/.vite/deps/x.js", "/_client/client.js", "/__gosolid/ssr.js", "/__open-in-editor", "/__open-in-editor?file=a.ts:1:2"];
    expect(toGo.filter((path) => !go.test(path))).toEqual([]);
    expect(toVite.filter((path) => go.test(path))).toEqual([]);
  });

  it("opens a new connection to Go for each request and times out a hung one", () => {
    const [options] = Object.values(goServerProxy("http://go"));
    expect(options?.agent).toBeInstanceOf(Agent);
    expect(options?.agent).toMatchObject({ keepAlive: false });
    expect(options?.proxyTimeout).toBe(GO_PROXY_TIMEOUT);
  });
});

describe("devOptimizeDeps", () => {
  const runtime = ["@lunarhue/gosolid", "@lunarhue/gosolid/client", "@lunarhue/gosolid/data", "@lunarhue/gosolid/router"];
  let dir = "";
  beforeEach(() => {
    // The real path, since a package counts as installed by where it really is.
    dir = realpathSync(mkdtempSync(join(tmpdir(), "gosolid-deps-")));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const install = (at: string): void => {
    const exports = Object.fromEntries([".", "./client", "./data", "./router"].map((path) => [path, "./index.js"]));
    write(dir, `${at}/package.json`, JSON.stringify({ name: "@lunarhue/gosolid", type: "module", exports }));
    write(dir, `${at}/index.js`, "export {};\n");
  };

  it("includes the installed runtime and scans the routes", () => {
    install("node_modules/@lunarhue/gosolid");
    expect(devOptimizeDeps(dir, "src/routes", undefined)).toEqual({
      include: runtime,
      entries: ["src/routes/**/{page,page.client,layout,error,not-found}.{ts,tsx}"],
    });
    expect(devOptimizeDeps(dir, "(app)/routes", "web/entry.tsx").entries).toEqual([
      "web/entry.tsx",
      "\\(app\\)/routes/**/{page,page.client,layout,error,not-found}.{ts,tsx}",
    ]);
  });

  it("leaves out a runtime that is missing or linked from source", () => {
    expect(devOptimizeDeps(dir, "src/routes", undefined).include).toEqual([]);
    install("packages/router");
    mkdirSync(join(dir, "node_modules/@lunarhue"), { recursive: true });
    symlinkSync(join(dir, "packages/router"), join(dir, "node_modules/@lunarhue/gosolid"), "dir");
    expect(devOptimizeDeps(dir, "src/routes", undefined).include).toEqual([]);
  });

  it("leaves out what the app excludes", () => {
    install("node_modules/@lunarhue/gosolid");
    expect(devOptimizeDeps(dir, "src/routes", undefined, ["@lunarhue/gosolid/data"]).include).toEqual(runtime.filter((id) => !id.endsWith("/data")));
    expect(devOptimizeDeps(dir, "src/routes", undefined, ["@lunarhue/gosolid"]).include).toEqual([]);
  });

  it("respects exclusions from both the app and its client environment", async () => {
    install("node_modules/@lunarhue/gosolid");
    write(dir, "src/routes/page.ts", page("admin"));
    const config = await resolveConfig(
      {
        root: dir,
        configFile: false,
        logLevel: "silent",
        plugins: [gosolid()],
        optimizeDeps: { exclude: ["@lunarhue/gosolid/data"] },
        environments: { client: { optimizeDeps: { exclude: ["@lunarhue/gosolid/router"] } } },
      },
      "serve",
    );
    expect(config.environments.client?.optimizeDeps.include).toEqual(["@lunarhue/gosolid", "@lunarhue/gosolid/client"]);
  });

  it("adds to the app's own optimizeDeps in dev and leaves builds alone", async () => {
    install("node_modules/@lunarhue/gosolid");
    write(dir, "src/routes/page.ts", page("admin"));
    const inline = (): InlineConfig => ({ root: dir, configFile: false, logLevel: "silent", plugins: [gosolid()], optimizeDeps: { include: ["mine"], entries: "src/extra.ts" } });
    const serve = (await resolveConfig(inline(), "serve")).environments.client?.optimizeDeps;
    expect(serve?.include).toEqual(["mine", ...runtime]);
    expect(serve?.entries).toEqual(["src/extra.ts", "src/routes/**/{page,page.client,layout,error,not-found}.{ts,tsx}"]);
    const build = (await resolveConfig(inline(), "build")).environments.client?.optimizeDeps;
    expect(build?.include).toEqual(["mine"]);
    expect(build?.entries).toBe("src/extra.ts");
  });
});

describe("requestedRoutes", () => {
  it("reads every route parameter, sorted and each once", () => {
    expect(requestedRoutes("/__gosolid/ssr.js")).toBeUndefined();
    expect(requestedRoutes("/__gosolid/ssr.js?x=1")).toBeUndefined();
    expect(requestedRoutes("/__gosolid/ssr.js?route=not-found")).toEqual(["not-found"]);
    expect(requestedRoutes("/__gosolid/ssr.js?route=%2Fmachines%2F%5Bid%5D&route=%2F&route=%2F")).toEqual(["/", "/machines/[id]"]);
  });
});

describe("keepsRevision", () => {
  it("keeps it for Go sources, and for edits to *.client modules and plain stylesheets", () => {
    for (const file of ["/app/main.go", "/app/go.mod", "/app/go.sum", "C:\\app\\go.work"]) {
      expect(keepsRevision("change", file)).toBe(true);
      expect(keepsRevision("add", file)).toBe(true);
    }
    for (const file of ["/app/src/a.css", "/app/src/a.scss", "/app/src/w.client.tsx", "/app/src/routes/page.client.ts"]) {
      expect(keepsRevision("change", file)).toBe(true);
      expect(keepsRevision("add", file)).toBe(false);
      expect(keepsRevision("unlink", file)).toBe(false);
    }
  });

  it("makes a new one for server code, CSS modules and inlined stylesheets", () => {
    for (const file of ["/app/src/routes/page.tsx", "/app/src/app.ts", "/app/src/db.server.ts", "/app/src/a.module.css", "/app/goals.md"]) {
      expect(keepsRevision("change", file)).toBe(false);
    }
    expect(keepsRevision("change", "/app/src/a.css", (file) => file === "/app/src/a.css")).toBe(false);
  });
});

describe("createCodegenRunner", () => {
  it("collapses quick triggers into one run and never overlaps", async () => {
    let active = 0;
    let most = 0;
    let finish: (() => void) | undefined;
    const run = vi.fn<RunCommand>(async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise<void>((done) => (finish = done));
      active -= 1;
      return 0;
    });
    const runner = createCodegenRunner({ command: "gen", cwd: "/", delay: 5, run });
    runner.trigger();
    runner.trigger();
    runner.trigger();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));

    // Changes during a run queue exactly one more.
    runner.trigger();
    await new Promise((done) => setTimeout(done, 20));
    runner.trigger();
    await new Promise((done) => setTimeout(done, 20));
    expect(run).toHaveBeenCalledTimes(1);
    finish?.();
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    finish?.();
    await runner.idle();
    expect(run).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });

  it("reports a failed run", async () => {
    const onError = vi.fn<(message: string) => void>();
    const runner = createCodegenRunner({ command: "gen", cwd: "/", delay: 0, run: () => Promise.resolve(2), onError });
    runner.trigger();
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(`gosolid[GS408]: "gen" exited with code 2.`));
    await runner.idle();
  });

  it("cancels a waiting run on close", async () => {
    const run = vi.fn<RunCommand>(() => Promise.resolve(0));
    const runner = createCodegenRunner({ command: "gen", cwd: "/", delay: 5, run });
    runner.trigger();
    runner.close();
    await runner.idle();
    await new Promise((done) => setTimeout(done, 20));
    expect(run).not.toHaveBeenCalled();
  });
});

describe("codegen watch", () => {
  it("turns globs into regular expressions", () => {
    expect(globToRegExp("**/*.go").test("a/b/c.go")).toBe(true);
    expect(globToRegExp("**/*.go").test("c.go")).toBe(true);
    expect(globToRegExp("*.go").test("a/c.go")).toBe(false);
    expect(globToRegExp("cmd/{api,web}/*.go").test("cmd/web/main.go")).toBe(true);
    expect(globToRegExp("cmd/{api,web}/*.go").test("cmd/cli/main.go")).toBe(false);
    expect(globToRegExp("v?.go").test("v1.go")).toBe(true);
    expect(globToRegExp("a.go").test("abgo")).toBe(false);
  });

  it("watches the folder above each glob, or a folder's Go files", () => {
    const watch = codegenWatch("/app/web", ["../**/*.go", "../schema"]);
    expect(watch.dirs).toEqual(["/app", "/app/schema"]);
    expect(watch.matches("/app/go/server.go")).toBe(true);
    expect(watch.matches("/app/schema/types.go")).toBe(true);
    expect(watch.matches("/app/web/src/page.tsx")).toBe(false);
    expect(watch.matches("/elsewhere/x.go")).toBe(false);
  });

  it("defaults to every Go file under the root", () => {
    const watch = codegenWatch("/app");
    expect(watch.dirs).toEqual(["/app"]);
    expect(watch.matches("/app/a/b.go")).toBe(true);
  });
});

/** A fake browser global: a console that records calls and an event target. */
function fakeBrowser() {
  const calls: string[] = [];
  const sent: { level: string; message: string }[] = [];
  const listeners = new Map<string, (event: DevConsoleEvent) => void>();
  const record = (level: string) => (...args: unknown[]) => calls.push(`${level} ${args.map(String).join(" ")}`);
  const scope: DevConsoleScope = {
    console: { log: record("log"), info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug") },
    addEventListener: (type, listener) => listeners.set(type, listener),
  };
  const hot = { send: (event: string, data: { level: string; message: string }) => sent.push(event === CLIENT_LOG_EVENT ? data : { level: "?", message: event }) };
  const call = (level: string, ...args: unknown[]): void => scope.console[level]?.(...args);
  const fire = (type: string, event: DevConsoleEvent): void => listeners.get(type)?.(event);
  return { calls, sent, scope, hot, call, fire };
}

describe("dev console", () => {
  it("forwards every console level and still calls the original", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, true, browser.scope);
    browser.call("log", "clicked machine", "m1");
    browser.call("info", 1, true, null, undefined, 2n);
    browser.call("warn", "hydration mismatch on", { tagName: "SPAN" });
    browser.call("error", new TypeError("cannot read properties of undefined"));
    browser.call("debug", "quiet");
    expect(browser.calls).toEqual([
      "log clicked machine m1",
      "info 1 true null undefined 2",
      "warn hydration mismatch on [object Object]",
      "error TypeError: cannot read properties of undefined",
      "debug quiet",
    ]);
    expect(browser.sent.map((item) => item.level)).toEqual(["log", "info", "warn", "error"]);
    expect(browser.sent.slice(0, 3).map((item) => item.message)).toEqual(["clicked machine m1", "1 true null undefined 2n", "hydration mismatch on <span>"]);
    expect(browser.sent[3]?.message).toMatch(/^TypeError: cannot read properties of undefined\n\s+at /);
  });

  it("serializes objects shallowly and survives cycles", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, true, browser.scope);
    const loop: Record<string, unknown> = { id: "m1", fn: Math.max, deep: { a: { b: { c: { d: 1 } } } }, list: [1, [2, [3, [4]]]] };
    loop.self = loop;
    browser.call("log", loop);
    expect(JSON.parse(browser.sent[0]?.message ?? "")).toEqual({
      id: "m1",
      fn: "[Function max]",
      deep: { a: { b: "[Object]" } },
      list: [1, [2, "[Array]"]],
      self: "[Circular]",
    });
    const trap = { get boom(): never {
      throw new Error("no");
    } };
    browser.call("log", trap);
    expect(browser.sent[1]?.message).toBe('{"boom":"[Unreadable]"}');
  });

  it("forwards only warnings and errors in errors mode", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, "errors", browser.scope);
    browser.call("log", "a");
    browser.call("info", "b");
    browser.call("warn", "c");
    browser.call("error", "d");
    expect(browser.calls).toEqual(["log a", "info b", "warn c", "error d"]);
    expect(browser.sent).toEqual([
      { level: "warn", message: "c" },
      { level: "error", message: "d" },
    ]);
  });

  it("forwards uncaught errors and unhandled rejections", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, "errors", browser.scope);
    const error = new Error("boom");
    error.stack = "Error: boom\n    at x (a.ts:1:1)";
    browser.fire("error", { error, message: "Uncaught Error: boom" });
    browser.fire("error", { message: "Script error." });
    browser.fire("unhandledrejection", { reason: "nope" });
    expect(browser.sent).toEqual([
      { level: "error", message: "Uncaught Error: boom\n    at x (a.ts:1:1)" },
      { level: "error", message: "Uncaught Script error." },
      { level: "error", message: "Unhandled rejection: nope" },
    ]);
  });

  it("wraps the console once however often it runs", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, true, browser.scope);
    const wrapped = browser.scope.console.log;
    installDevConsole(browser.hot, true, browser.scope);
    expect(browser.scope.console.log).toBe(wrapped);
    browser.call("log", "once");
    expect(browser.sent).toEqual([{ level: "log", message: "once" }]);
    expect(browser.calls).toEqual(["log once"]);
  });

  it("does nothing without import.meta.hot and survives a broken socket", () => {
    const browser = fakeBrowser();
    installDevConsole(undefined, true, browser.scope);
    browser.call("log", "a");
    expect(browser.sent).toEqual([]);
    installDevConsole({ send: () => {
      throw new Error("closed");
    } }, true, browser.scope);
    browser.call("log", "b");
    expect(browser.calls).toEqual(["log a", "log b"]);
  });

  it("doesn't forward the error Vite logs after a send fails on a closed socket", async () => {
    const browser = fakeBrowser();
    let sends = 0;
    const send = (): void => {
      sends += 1;
      // Without the fix this repeats forever, so stop failing after a few sends.
      if (sends > 5) return;
      // Vite's HMR client catches the rejected send and logs it in a later microtask.
      Promise.reject(new Error("send was called before connect")).catch((error: unknown) => browser.call("error", "[vite]", error));
    };
    installDevConsole({ send }, true, browser.scope);
    browser.call("log", "clicked");
    await new Promise((done) => {
      setTimeout(done, 0);
    });
    expect(sends).toBe(1);
    expect(browser.calls).toEqual(["log clicked", "error [vite] Error: send was called before connect"]);
  });

  it("skips only errors that start with Vite's prefix", () => {
    const browser = fakeBrowser();
    installDevConsole(browser.hot, true, browser.scope);
    browser.call("error", "[vite] failed to connect to websocket");
    browser.call("log", "[vite] server connection lost");
    browser.call("error", "request failed", "[vite]");
    browser.call("error", new Error("boom"));
    expect(browser.sent.map((item) => item.message.split("\n")[0])).toEqual(["[vite] server connection lost", "request failed [vite]", "Error: boom"]);
    expect(browser.calls).toHaveLength(4);
  });

  it("ships as source that runs on its own", () => {
    const source = devConsoleModule("errors");
    expect(source).toContain("import.meta.hot");
    expect(source).toContain(JSON.stringify(CLIENT_LOG_EVENT));
    const browser = fakeBrowser();
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function("hot", "globalThis", source.replace("import.meta.hot", "hot"))(browser.hot, browser.scope);
    browser.call("log", "skip");
    browser.call("warn", "sent");
    expect(browser.sent).toEqual([{ level: "warn", message: "sent" }]);
  });
});

describe("browser log", () => {
  it("prints what the browser sends and drops malformed messages", () => {
    const lines: string[] = [];
    const logger: Pick<Logger, "info" | "warn" | "error"> = {
      info: (msg) => lines.push(`info ${msg}`),
      warn: (msg) => lines.push(`warn ${msg}`),
      error: (msg) => lines.push(`error ${msg}`),
    };
    const handle = browserLogHandler(logger, { timings: "summary", assets: false, browser: "errors", color: false });
    handle({ level: "log", message: "hidden" });
    handle({ level: "warn", message: "hydration mismatch on <span>" });
    handle({ level: "error", message: "TypeError: x" });
    handle(null);
    handle({ level: "error" });
    expect(lines).toEqual(["warn   web   WARN  hydration mismatch on <span>", "error   web   ERROR TypeError: x"]);
  });

  it("listens on the HMR socket unless browser is false", async () => {
    for (const browser of [true, "errors", false] as const) {
      let on: { readonly mock: { readonly calls: readonly (readonly unknown[])[] } } | undefined;
      const spy: Plugin = {
        name: "spy",
        enforce: "pre",
        configureServer(server) {
          on = vi.spyOn(server.ws, "on");
        },
      };
      const server = await createServer({
        root: tmpdir(),
        configFile: false,
        logLevel: "silent",
        plugins: [spy, gosolid({ log: { browser } })],
        server: { middlewareMode: true, ws: false },
      });
      expect(on?.mock.calls.some((call) => call[0] === CLIENT_LOG_EVENT)).toBe(browser !== false);
      await server.close();
    }
  });
});

const serve = (dir: string, options: GoSolidPluginOptions): Promise<ViteDevServer> =>
  createServer({
    root: dir,
    configFile: false,
    logLevel: "silent",
    plugins: [gosolid({ clientEntry: "src/entry-client.ts", ...options })],
    server: { middlewareMode: true, ws: false },
  });

describe("dev console injection", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const app = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-console-"));
    dirs.push(dir);
    write(dir, "src/entry-client.ts", `console.log("hi");\n`);
    write(dir, "src/other.ts", `export const x = 1;\n`);
    write(dir, "src/entry-server.ts", `(globalThis as Record<string, unknown>).__render = () => "ok";\n`);
    return dir;
  };

  it("imports the dev console from the client entry only", async () => {
    const server = await serve(app(), { log: { browser: "errors" } });
    const http = createHttpServer(server.middlewares);
    try {
      await new Promise<void>((done) => http.listen(0, "127.0.0.1", done));
      const address = http.address();
      if (address === null || typeof address === "string") throw new Error("the test server has no port");
      // The way a browser loads them.
      const get = async (path: string): Promise<string> => (await fetch(`http://127.0.0.1:${address.port}${path}`)).text();
      const entryModule = await get("/src/entry-client.ts");
      expect(entryModule).toMatch(
        /^import "\/@id\/__x00__virtual:gosolid\/dev-styles";\s*import "\/@id\/__x00__virtual:gosolid\/dev-console";\s*console\.log\("hi"\);/,
      );
      expect(await get("/src/other.ts")).not.toContain(DEV_CONSOLE_ID);
      const virtual = await get(`/@id/__x00__${DEV_CONSOLE_ID}`);
      expect(virtual).toContain('"errors"');
      expect(virtual).toContain("gosolid.devConsole");
      // Vite gives the module its own HMR context.
      expect(virtual).toContain("createHotContext");
    } finally {
      await new Promise<void>((done) => http.close(() => done()));
      await server.close();
    }
  });

  it("leaves the entry alone with browser false", async () => {
    const server = await serve(app(), { log: { browser: false } });
    try {
      const entryModule = await server.environments.client.transformRequest("/src/entry-client.ts");
      expect(entryModule?.code).not.toContain(DEV_CONSOLE_ID);
      expect(entryModule?.code).toContain(DEV_STYLES_ID);
    } finally {
      await server.close();
    }
  });

  it("adds nothing to a build", async () => {
    const dir = app();
    const builder = await createBuilder({
      root: dir,
      configFile: false,
      logLevel: "silent",
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" })],
    });
    await builder.buildApp();
    const out = join(dir, "dist");
    const files = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".js"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const code = readFileSync(join(out, file), "utf8");
      expect(code).not.toContain("gosolid.devConsole");
      expect(code).not.toContain(CLIENT_LOG_EVENT);
      expect(code).not.toContain("data-vite-dev-id");
    }
  });
});

// A <head> with links and Vite's injected styles, for installDevStyles.
function fakeHead(links: readonly string[], styles: readonly string[] = []) {
  const head: { tag: string; attrs: Record<string, string> }[] = [
    ...links.map((href) => ({ tag: "link", attrs: { rel: "stylesheet", href } })),
    ...styles.map((id) => ({ tag: "style", attrs: { "data-vite-dev-id": id } })),
  ];
  const element = (node: { tag: string; attrs: Record<string, string> }): DevStylesElement => ({
    getAttribute: (name) => node.attrs[name] ?? null,
    remove: () => {
      head.splice(head.indexOf(node), 1);
    },
  });
  const doc: DevStylesDocument = {
    head: "head",
    querySelectorAll(selector) {
      if (selector === "style[data-vite-dev-id]") return head.filter((node) => node.tag === "style").map(element);
      if (selector === 'link[rel="stylesheet"][href$="?direct"]') {
        return head.filter((node) => node.tag === "link" && node.attrs.rel === "stylesheet" && (node.attrs.href ?? "").endsWith("?direct")).map(element);
      }
      throw new Error(`unexpected selector ${selector}`);
    },
  };
  const observers: { callback: () => void; target: unknown; connected: boolean }[] = [];
  const Observer: DevStylesObserver = class {
    readonly entry: { callback: () => void; target: unknown; connected: boolean };
    constructor(callback: () => void) {
      this.entry = { callback, target: undefined, connected: false };
      observers.push(this.entry);
    }
    observe = (target: unknown): void => {
      this.entry.target = target;
      this.entry.connected = true;
    };
    disconnect = (): void => {
      this.entry.connected = false;
    };
  };
  return {
    doc,
    Observer,
    observers,
    hrefs: () => head.filter((node) => node.tag === "link").map((node) => node.attrs.href),
    inject(id: string) {
      head.push({ tag: "style", attrs: { "data-vite-dev-id": id } });
      for (const observer of observers) if (observer.connected) observer.callback();
    },
  };
}

describe("dev styles", () => {
  it("removes a ?direct link once Vite injects the same stylesheet", () => {
    const head = fakeHead(["/src/app.css?direct", "/src/routes/home.css?direct", "/brand.css", "/@fs/repo/ui/ui.css?direct"]);
    installDevStyles("/app", head.doc, head.Observer);
    expect(head.observers.map((observer) => [observer.target, observer.connected])).toEqual([["head", true]]);

    head.inject("/app/src/app.css");
    expect(head.hrefs()).toEqual(["/src/routes/home.css?direct", "/brand.css", "/@fs/repo/ui/ui.css?direct"]);
    head.inject("/app/src/other.css");
    head.inject("/repo/ui/ui.css");
    head.inject("/app/src/routes/home.css");
    // Links without ?direct aren't the dev server's.
    expect(head.hrefs()).toEqual(["/brand.css"]);
    expect(head.observers[0]?.connected).toBe(false);
  });

  it("finds the file of a link under the dev server's base", () => {
    const head = fakeHead(["/_client/src/app.css?direct", "/_client/@fs/repo/ui.css?direct", "/src/app.css?direct"], ["/app/src/app.css", "/repo/ui.css"]);
    installDevStyles("/app", head.doc, head.Observer, "/_client/");
    expect(head.hrefs()).toEqual(["/src/app.css?direct"]);
  });

  it("removes what is already injected and watches nothing when no link is left", () => {
    const head = fakeHead(["/src/app.css?direct", "https://cdn.example/x.css?direct"], ["/app/src/app.css"]);
    installDevStyles("/app", head.doc, head.Observer);
    expect(head.hrefs()).toEqual(["https://cdn.example/x.css?direct"]);
    expect(head.observers).toEqual([]);
  });

  it("maps a Windows /@fs/ path to Vite's id", () => {
    const head = fakeHead(["/@fs/C:/repo/ui.css?direct"], ["C:/repo/ui.css"]);
    installDevStyles("C:/app", head.doc, head.Observer);
    expect(head.hrefs()).toEqual([]);
  });

  it("does nothing without a document", () => {
    expect(() => installDevStyles("/app", undefined, undefined)).not.toThrow();
  });

  it("ships as source that runs on its own", () => {
    const head = fakeHead(["/src/app.css?direct"], ["/app/src/app.css"]);
    const source = devStylesModule("/app");
    expect(source).toContain(JSON.stringify("/app"));
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function("globalThis", source)({ document: head.doc, MutationObserver: head.Observer });
    expect(head.hrefs()).toEqual([]);
  });
});
