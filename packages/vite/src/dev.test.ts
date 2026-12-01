import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createServer, type ViteDevServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codegenWatch, createCodegenRunner, globToRegExp, goServerProxy, installCodegen, SERVER_RESTARTED_EVENT, type RunCommand } from "./dev.js";
import { solidgo, type SolidGoPluginOptions } from "./index.js";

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

const page = (role: string): string => `export const meta = { auth: { role: ${JSON.stringify(role)} } };\nexport default () => null;\n`;
const entry = (text: string): string => `Object.assign(globalThis, { render: () => ${JSON.stringify(text)} });\n`;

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

  const start = async (files: Record<string, string>, options: SolidGoPluginOptions = {}): Promise<Running> => {
    const dir = mkdtempSync(join(tmpdir(), "solidgo-dev-"));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    for (const [file, content] of Object.entries(files)) write(dir, file, content);
    const server = await createServer({
      root: dir,
      configFile: false,
      logLevel: "silent",
      plugins: [solidgo({ ssrEntry: "src/entry-server.ts", ...options })],
      server: { middlewareMode: true, ws: false },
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
    const first = await fetch(app.url("/__solidgo/routes.json"));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const etag = first.headers.get("etag");
    expect(etag).toBe(`"${first.headers.get("x-solidgo-ssr-rev")}"`);
    expect(await first.json()).toMatchObject({ version: 1, routes: [{ id: "/", meta: { auth: { role: "admin" } } }] });

    const again = await fetch(app.url("/__solidgo/routes.json"), { headers: { "If-None-Match": etag ?? "" } });
    expect(again.status).toBe(304);
    expect(again.headers.get("etag")).toBe(etag);

    // A change to a route makes a new revision with the new meta.
    const file = write(app.dir, "src/routes/page.ts", page("owner"));
    app.server.watcher.emit("change", file);
    await vi.waitFor(async () => {
      const next = await fetch(app.url("/__solidgo/routes.json"), { headers: { "If-None-Match": etag ?? "" } });
      expect(next.status).toBe(200);
      expect(next.headers.get("etag")).not.toBe(etag);
      expect(await next.json()).toMatchObject({ routes: [{ meta: { auth: { role: "owner" } } }] });
    });
  });

  it("lists a route added while the server runs", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    await fetch(app.url("/__solidgo/routes.json"));
    app.server.watcher.emit("add", write(app.dir, "src/routes/about/page.ts", "export default () => null;\n"));
    expect(await (await fetch(app.url("/__solidgo/routes.json"))).json()).toMatchObject({ routes: [{ id: "/" }, { id: "/about" }] });
  });

  it("answers 404 for ssr.js without a server entry", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    const res = await fetch(app.url("/__solidgo/ssr.js"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(await res.json()).toEqual({ error: "solidgo: there is no server entry at src/entry-server.ts. Create it, or set ssrEntry in solidgo()." });
  });

  it("bundles ssr.js and builds it again after a change", async () => {
    const app = await start({ "src/routes/page.ts": page("admin"), "src/entry-server.ts": entry("first") });
    const first = await fetch(app.url("/__solidgo/ssr.js"));
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    const code = await first.text();
    expect(code).toMatch(/^\(function\(\)/);
    expect(code).toContain(`"first"`);
    const etag = first.headers.get("etag") ?? "";
    expect((await fetch(app.url("/__solidgo/ssr.js"), { headers: { "If-None-Match": etag } })).status).toBe(304);

    app.server.watcher.emit("change", write(app.dir, "src/entry-server.ts", entry("second")));
    const next = await fetch(app.url("/__solidgo/ssr.js"), { headers: { "If-None-Match": etag } });
    expect(next.status).toBe(200);
    expect(Number(next.headers.get("x-solidgo-ssr-rev")?.split("-")[1])).toBeGreaterThan(Number(etag.slice(1, -1).split("-")[1]));
    expect(await next.text()).toContain(`"second"`);
  });

  it("ignores changes to generated types", async () => {
    const app = await start({ "src/routes/page.ts": page("admin") });
    const rev = (await fetch(app.url("/__solidgo/routes.json"))).headers.get("x-solidgo-ssr-rev");
    app.server.watcher.emit("change", join(app.dir, ".solidgo/routes.gen.d.ts"));
    expect((await fetch(app.url("/__solidgo/routes.json"))).headers.get("x-solidgo-ssr-rev")).toBe(rev);
  });

  it("broadcasts solidgo:server-restarted on server-ready", async () => {
    const app = await start({});
    const send = vi.spyOn(app.server.ws, "send");
    const res = await fetch(app.url("/__solidgo/server-ready"), { method: "POST" });
    expect(res.status).toBe(204);
    expect(send).toHaveBeenCalledWith({ type: "custom", event: SERVER_RESTARTED_EVENT, data: { timestamp: expect.any(Number) } });

    const wrong = await fetch(app.url("/__solidgo/server-ready"));
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("allow")).toBe("POST");
  });

  it("passes other paths on to Vite", async () => {
    const app = await start({ "hello.txt": "hi" });
    expect(await (await fetch(app.url("/hello.txt"))).text()).toBe("hi");
  });

  it("proxies everything but Vite's own paths to goServer", async () => {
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
    const app = await start({ "src/routes/page.ts": page("admin"), "src/entry-client.ts": "export {};\n" }, { goServer: `http://127.0.0.1:${address.port}` });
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
    expect((await fetch(app.url("/__solidgo/routes.json"))).status).toBe(200);
    expect((await fetch(app.url("/src/entry-client.ts"))).status).toBe(200);
    expect(seen).toEqual([]);
  });

  it("matches the Go dev proxy's split of paths", () => {
    const [pattern] = Object.keys(goServerProxy("http://go"));
    const go = new RegExp(pattern ?? "");
    const toGo = ["/", "/login", "/_data/x", "/srcfoo", "/api/v1"];
    const toVite = ["/@vite/client", "/@fs/x.ts", "/@id/__x00__v", "/src/a.tsx", "/node_modules/.vite/deps/x.js", "/_client/client.js", "/__solidgo/ssr.js"];
    expect(toGo.filter((path) => !go.test(path))).toEqual([]);
    expect(toVite.filter((path) => go.test(path))).toEqual([]);
  });

  it("runs codegen at startup and when a watched Go file changes", async () => {
    const app = await start({});
    const run = vi.fn<RunCommand>(() => Promise.resolve(0));
    const runner = installCodegen(app.server, { command: "make gen", watch: "../api/**/*.go" }, run);
    await runner.idle();
    expect(run).toHaveBeenCalledWith("make gen", app.server.config.root);

    app.server.watcher.emit("change", join(app.dir, "src/other.go"));
    app.server.watcher.emit("change", join(app.dir, "../api/internal/user.go"));
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    runner.close();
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
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(`solidgo: "gen" exited with code 2.`));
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
