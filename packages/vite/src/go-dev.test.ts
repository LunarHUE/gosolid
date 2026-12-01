import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGoDev,
  devUrlFor,
  formatGoLog,
  goTarget,
  installGoDev,
  nodeGoDeps,
  resolveGoOptions,
  SERVER_BINARY,
  type GoCommand,
  type GoDevDeps,
  type ResolvedGoOptions,
} from "./go-dev.js";

interface FakeProcess {
  readonly cmd: GoCommand;
  readonly signals: string[];
  stopped: boolean;
  exit: (code: number | null) => void;
}

/** Deps that record every command and fail `go build` while `buildFails` is set. */
function fakeDeps(options: { solidgo?: boolean } = {}) {
  const log: string[] = [];
  const started: FakeProcess[] = [];
  const state = { buildFails: false };
  const deps: GoDevDeps = {
    hasSolidgo: () => options.solidgo ?? true,
    info: (message) => log.push(`info ${message}`),
    warn: (message) => log.push(`warn ${message}`),
    error: (message) => log.push(`error ${message}`),
    run(cmd) {
      log.push(`run ${cmd.shell === true ? cmd.command : [cmd.command, ...cmd.args].join(" ")}`);
      return Promise.resolve(cmd.command === "go" && cmd.args[0] === "build" && state.buildFails ? 1 : 0);
    },
    start(cmd) {
      const proc: FakeProcess = { cmd, signals: [], stopped: false, exit: () => undefined };
      const exited = new Promise<number | null>((done) => {
        proc.exit = done;
      });
      const { exit } = proc;
      started.push(proc);
      log.push(`start ${[cmd.command, ...cmd.args].join(" ")}`);
      return {
        exited,
        kill: (signal) => proc.signals.push(signal),
        stop: async () => {
          proc.stopped = true;
          log.push(`stop ${started.indexOf(proc)}`);
          exit(null);
          await exited;
        },
      };
    },
  };
  return { deps, log, started, state };
}

const go = (overrides: Partial<ResolvedGoOptions> = {}): ResolvedGoOptions => ({ ...resolveGoOptions("/app", {}, {}), ...overrides });

describe("resolveGoOptions", () => {
  it("fills in defaults against the root", () => {
    expect(resolveGoOptions("/app", {}, {})).toEqual({
      dir: "/app",
      pkg: ".",
      addr: "127.0.0.1:8080",
      args: [],
      watch: [],
      external: undefined,
      gen: true,
    });
    expect(resolveGoOptions("/app/web", { dir: "../server", pkg: "cmd/api" }, {})).toMatchObject({ dir: "/app/server", pkg: "cmd/api" });
  });

  it("lets SOLIDGO_GO_SERVER override external", () => {
    expect(resolveGoOptions("/app", { external: "http://127.0.0.1:1" }, {}).external).toBe("http://127.0.0.1:1");
    expect(resolveGoOptions("/app", { external: "http://127.0.0.1:1" }, { SOLIDGO_GO_SERVER: "127.0.0.1:2345" }).external).toBe("http://127.0.0.1:2345");
    expect(resolveGoOptions("/app", {}, { SOLIDGO_GO_SERVER: "" }).external).toBeUndefined();
  });

  it("proxies to addr, or to external", () => {
    expect(goTarget(go())).toBe("http://127.0.0.1:8080");
    expect(goTarget(go({ addr: ":9000" }))).toBe("http://127.0.0.1:9000");
    expect(goTarget(go({ external: "http://127.0.0.1:2345" }))).toBe("http://127.0.0.1:2345");
  });

  it("builds SOLIDGO_DEV from the bound address", () => {
    expect(devUrlFor({ address: "127.0.0.1", family: "IPv4", port: 5174 })).toBe("http://127.0.0.1:5174");
    expect(devUrlFor({ address: "::", family: "IPv6", port: 5173 })).toBe("http://127.0.0.1:5173");
    expect(devUrlFor({ address: "::1", family: "IPv6", port: 5173 })).toBe("http://[::1]:5173");
  });
});

const options = (overrides: Partial<ResolvedGoOptions> = {}) => ({
  root: "/app/web",
  go: go({ dir: "/app", args: ["--addr", "127.0.0.1:8080"], ...overrides }),
  devUrl: "http://127.0.0.1:5174",
  genOut: "/app/web/src/capabilities.gen.ts",
  delay: 1,
});

async function firstCommand(gen: ResolvedGoOptions["gen"], solidgo: boolean): Promise<string | undefined> {
  const { deps, log } = fakeDeps({ solidgo });
  const dev = createGoDev(options({ gen, pkg: "cmd/api" }), deps);
  dev.trigger();
  await dev.idle();
  await dev.close();
  return log[0];
}

describe("createGoDev", () => {

  it("runs gen, builds and starts the server with SOLIDGO_DEV", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    const binary = join("/app", SERVER_BINARY);
    expect(log).toEqual([
      "run solidgo gen --pkg . --out /app/web/src/capabilities.gen.ts",
      `run go build -o ${binary} .`,
      `start ${binary} --addr 127.0.0.1:8080`,
      "info solidgo: started the Go server, proxied at http://127.0.0.1:8080",
    ]);
    expect(started[0]?.cmd).toMatchObject({ cwd: "/app", env: { SOLIDGO_DEV: "http://127.0.0.1:5174", SOLIDGO_LOG_FORMAT: "json" } });
    await dev.close();
    expect(started[0]?.stopped).toBe(true);
  });

  it("falls back to go run, a custom command, or no codegen", async () => {
    expect(await firstCommand(true, false)).toBe("run go run github.com/lunarhue/solidgo/go/cmd/solidgo gen --pkg cmd/api --out /app/web/src/capabilities.gen.ts");
    expect(await firstCommand("make gen", true)).toBe("run make gen");
    expect(await firstCommand(false, true)).toBe(`run go build -o ${join("/app", SERVER_BINARY)} ./cmd/api`);
  });

  it("rebuilds and swaps the server on a change", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    log.length = 0;

    dev.trigger();
    dev.trigger();
    await dev.idle();
    expect(log.filter((line) => !line.startsWith("info"))).toEqual([
      "run solidgo gen --pkg . --out /app/web/src/capabilities.gen.ts",
      `run go build -o ${join("/app", SERVER_BINARY)} .`,
      "stop 0",
      `start ${join("/app", SERVER_BINARY)} --addr 127.0.0.1:8080`,
    ]);
    expect(started.map((proc) => proc.stopped)).toEqual([true, false]);
    await dev.close();
  });

  it("keeps the previous server running when a build fails", async () => {
    const { deps, log, started, state } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();

    state.buildFails = true;
    log.length = 0;
    dev.trigger();
    await dev.idle();
    expect(log.slice(-2)).toEqual(["error solidgo: go build exited with code 1.", "error solidgo: the previous Go server keeps running."]);
    expect(started).toHaveLength(1);
    expect(started[0]?.stopped).toBe(false);

    state.buildFails = false;
    dev.trigger();
    await dev.idle();
    expect(started).toHaveLength(2);
    await dev.close();
  });

  it("reports a server that exits on its own", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    started[0]?.exit(2);
    await vi.waitFor(() => expect(log).toContain("error solidgo: the Go server exited with code 2; waiting for a change."));
    await dev.close();
  });

  it("only runs codegen with external set", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options({ external: "http://127.0.0.1:2345" }), deps);
    dev.trigger();
    await dev.idle();
    expect(log).toEqual(["run solidgo gen --pkg . --out /app/web/src/capabilities.gen.ts"]);
    expect(started).toEqual([]);
    await dev.close();
  });

  it("watches Go sources and the extra globs, not tests or tool folders", () => {
    const { deps } = fakeDeps();
    const dev = createGoDev(options({ watch: ["templates/**/*.tmpl"] }), deps);
    expect(dev.dirs).toEqual(["/app", "/app/templates"]);
    const matched = [
      "/app/main.go",
      "/app/internal/x.go",
      "/app/templates/a/page.tmpl",
      "/app/main_test.go",
      "/app/node_modules/x/y.go",
      "/app/.solidgo/tmp/x.go",
      "/app/dist/z.go",
      "/app/.git/a.go",
      "/app/web/src/page.tsx",
      "/app/web/src/capabilities.gen.ts",
    ].filter((file) => dev.matches(file));
    expect(matched).toEqual(["/app/main.go", "/app/internal/x.go", "/app/templates/a/page.tmpl"]);
  });
});

describe("formatGoLog", () => {
  it("formats slog JSON lines", () => {
    expect(formatGoLog(`{"time":"2026-01-01T00:00:00Z","level":"INFO","msg":"listening","addr":"http://127.0.0.1:8080","n":1}`)).toEqual({
      level: "info",
      text: "[go] INFO listening addr=http://127.0.0.1:8080 n=1",
    });
    expect(formatGoLog(`{"level":"WARN","msg":"slow"}`).level).toBe("warn");
    expect(formatGoLog(`{"level":"ERROR","msg":"boom"}`).level).toBe("error");
  });

  it("passes other lines through", () => {
    expect(formatGoLog("panic: oops")).toEqual({ level: "info", text: "[go] panic: oops" });
    expect(formatGoLog("[1,2]")).toEqual({ level: "info", text: "[go] [1,2]" });
  });
});

describe("installGoDev", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("starts Go with Vite's real port, rebuilds on a .go change and stops Go on close", async () => {
    dir = mkdtempSync(join(tmpdir(), "solidgo-go-dev-"));
    const { deps, log, started } = fakeDeps();
    const listeners = process.listeners("SIGTERM");
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
    installGoDev(server, resolveGoOptions(dir, {}, {}), deps);
    await server.listen();
    const address = server.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") throw new Error("Vite has no port");

    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]?.cmd.env?.SOLIDGO_DEV).toBe(`http://127.0.0.1:${address.port}`);

    server.watcher.emit("change", join(dir, "main.go"));
    server.watcher.emit("change", join(dir, "main_test.go"));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(log.filter((line) => line.startsWith("run go build"))).toHaveLength(2);

    expect(process.listeners("SIGTERM").length).toBeGreaterThan(listeners.length);
    await server.close();
    expect(started.every((proc) => proc.stopped)).toBe(true);
    expect(process.listeners("SIGTERM")).toEqual(listeners);
  });

  it("does nothing in middleware mode", async () => {
    dir = mkdtempSync(join(tmpdir(), "solidgo-go-dev-"));
    const { deps, log } = fakeDeps();
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { middlewareMode: true, ws: false } });
    installGoDev(server, resolveGoOptions(dir, {}, {}), deps);
    expect(log).toEqual(["error solidgo: the go option needs Vite's own HTTP server; it does nothing in middleware mode."]);
    await server.close();
  });
});

describe.skipIf(process.platform === "win32")("nodeGoDeps", () => {
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

  it("runs a command and passes its environment", async () => {
    const deps = nodeGoDeps(quiet);
    expect(await deps.run({ command: 'test "$X" = y', args: [], cwd: tmpdir(), env: { X: "y" }, shell: true })).toBe(0);
    expect(await deps.run({ command: "sh", args: ["-c", "exit 3"], cwd: tmpdir() })).toBe(3);
  });

  it("forwards the server's output and stops it with SIGTERM", async () => {
    const lines: string[] = [];
    const deps = nodeGoDeps({ ...quiet, info: (line) => lines.push(line) });
    const proc = deps.start({ command: "sh", args: ["-c", `echo '{"level":"INFO","msg":"up"}'; exec sleep 30`], cwd: tmpdir() });
    await vi.waitFor(() => expect(lines).toEqual(["[go] INFO up"]));
    await proc.stop(5000);
    expect(await proc.exited).toBeNull();
  });

  it("kills a server that ignores SIGTERM after the timeout", async () => {
    const lines: string[] = [];
    const deps = nodeGoDeps({ ...quiet, info: (line) => lines.push(line) });
    const proc = deps.start({ command: "sh", args: ["-c", `trap '' TERM; echo ready; while :; do sleep 1; done`], cwd: tmpdir() });
    await vi.waitFor(() => expect(lines).toEqual(["[go] ready"]));
    const before = Date.now();
    await proc.stop(200);
    expect(Date.now() - before).toBeGreaterThanOrEqual(150);
    expect(await proc.exited).toBeNull();
  });
});
