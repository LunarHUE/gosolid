import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createGoDev,
  devTagsFlag,
  devUrlFor,
  goTarget,
  installGoDev,
  nodeGoDeps,
  resolveGoOptions,
  SERVER_BINARY,
  type GoCommand,
  type GoDevDeps,
  type ResolvedGoOptions,
} from "./go-dev.js";
import { PID_FILE, type StopResult } from "./server-pid.js";

interface FakeProcess {
  readonly cmd: GoCommand;
  readonly signals: string[];
  stopped: boolean;
  exit: (code: number | null) => void;
}

/** Deps that record every command, fail `go build` while `buildFails` is set and print `genOutput` from codegen. */
function fakeDeps(options: { gosolid?: boolean } = {}) {
  const log: string[] = [];
  const started: FakeProcess[] = [];
  const state: { buildFails: boolean; genOutput: string; buildGate?: Promise<void> | undefined; stale: StopResult } = {
    buildFails: false,
    stale: { outcome: "missing" },
    genOutput: "unchanged /app/web/.gosolid/capabilities.gen.d.ts\n",
  };
  const deps: GoDevDeps = {
    hasGosolid: () => options.gosolid ?? true,
    stopStale(pidFile) {
      log.push(`stopStale ${pidFile}`);
      return Promise.resolve(state.stale);
    },
    info: (message) => log.push(`info ${message}`),
    warn: (message) => log.push(`warn ${message}`),
    error: (message) => log.push(`error ${message}`),
    run(cmd) {
      log.push(`run ${cmd.shell === true ? cmd.command : [cmd.command, ...cmd.args].join(" ")}`);
      if (cmd.command === "go" && cmd.args[0] === "build") {
        const result = state.buildFails ? { code: 1, output: "./main.go:3:2: undefined: foo\n" } : { code: 0, output: "" };
        return (state.buildGate ?? Promise.resolve()).then(() => result);
      }
      return Promise.resolve({ code: 0, output: state.genOutput });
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
      tags: [],
      goflags: "",
      watch: [],
      external: undefined,
      gen: true,
    });
    expect(resolveGoOptions("/app/web", { dir: "../server", pkg: "cmd/api" }, {})).toMatchObject({ dir: "/app/server", pkg: "cmd/api" });
  });

  it("merges the tags option with the -tags in GOFLAGS", () => {
    expect(resolveGoOptions("/app", { tags: ["sqlite", "gosolid_dev"] }, {}).tags).toEqual(["sqlite"]);
    expect(resolveGoOptions("/app", { tags: "a,b c" }, {}).tags).toEqual(["a", "b", "c"]);
    expect(devTagsFlag(resolveGoOptions("/app", { tags: ["sqlite"] }, { GOFLAGS: "-tags=netgo" }))).toBe("-tags=gosolid_dev,netgo,sqlite");
    expect(devTagsFlag(go())).toBe("-tags=gosolid_dev");
  });

  it.each([
    ["-mod=mod -tags=netgo,osusergo", "netgo,osusergo"],
    ["--tags=netgo -trimpath", "netgo"],
    ["'-tags=a b' '-ldflags=-s -w'", "a,b"],
    ['"-ldflags=-X main.v=-tags=no" "-tags=a b"', "a,b"],
    [`"-tags='a' 'b'"`, "a,b"],
    ["'-ldflags=-X -tags=no'\n-tags=a", "a"],
    ["-tags=a -tags=b", "b"],
    ["-tags=gosolid_dev,a", "a"],
  ])("reads the tags in GOFLAGS as go does: %s", (goflags, tags) => {
    expect(devTagsFlag(go({ goflags }))).toBe(`-tags=gosolid_dev,${tags}`);
  });

  it("lets GOSOLID_GO_SERVER override external", () => {
    expect(resolveGoOptions("/app", { external: "http://127.0.0.1:1" }, {}).external).toBe("http://127.0.0.1:1");
    expect(resolveGoOptions("/app", { external: "http://127.0.0.1:1" }, { GOSOLID_GO_SERVER: "127.0.0.1:2345" }).external).toBe("http://127.0.0.1:2345");
    expect(resolveGoOptions("/app", {}, { GOSOLID_GO_SERVER: "" }).external).toBeUndefined();
  });

  it("proxies to addr, or to external", () => {
    expect(goTarget(go())).toBe("http://127.0.0.1:8080");
    expect(goTarget(go({ addr: ":9000" }))).toBe("http://127.0.0.1:9000");
    expect(goTarget(go({ external: "http://127.0.0.1:2345" }))).toBe("http://127.0.0.1:2345");
  });

  it("builds GOSOLID_DEV from the bound address", () => {
    expect(devUrlFor({ address: "127.0.0.1", family: "IPv4", port: 5174 })).toBe("http://127.0.0.1:5174");
    expect(devUrlFor({ address: "::", family: "IPv6", port: 5173 })).toBe("http://127.0.0.1:5173");
    expect(devUrlFor({ address: "::1", family: "IPv6", port: 5173 })).toBe("http://[::1]:5173");
  });
});

const options = (overrides: Partial<ResolvedGoOptions> = {}) => ({
  root: "/app/web",
  go: go({ dir: "/app", args: ["--addr", "127.0.0.1:8080"], ...overrides }),
  devUrl: "http://127.0.0.1:5174",
  genOut: "/app/web/.gosolid/capabilities.gen.d.ts",
  delay: 1,
});

async function firstCommand(gen: ResolvedGoOptions["gen"], gosolid: boolean): Promise<string | undefined> {
  const { deps, log } = fakeDeps({ gosolid });
  const dev = createGoDev(options({ gen, pkg: "cmd/api" }), deps);
  dev.trigger();
  await dev.idle();
  await dev.close();
  return log.find((line) => line.startsWith("run"));
}

describe("createGoDev", () => {
  it("announces the build, then reports gen and readiness in the go format", async () => {
    const { deps, log, state } = fakeDeps();
    const dev = createGoDev(options(), deps);
    const info = () => log.filter((line) => line.startsWith("info")).map((line) => line.replace(/\d+(\.\d)?m?s/g, "Nms"));
    dev.trigger();
    expect(info()).toEqual([]);
    await dev.idle();
    expect(info()).toEqual([
      `info   go    ○ building ${join("..", SERVER_BINARY)}...`,
      "info   go    ✓ gen unchanged in Nms",
      "info   go    ✓ ready in Nms  (server running on http://127.0.0.1:8080)",
      "info   vite  ➜ proxied via http://127.0.0.1:5174",
    ]);

    log.length = 0;
    state.genOutput = "wrote /app/web/.gosolid/capabilities.gen.d.ts\n";
    dev.trigger("/app/app.go");
    dev.trigger("/app/other.go");
    await dev.idle();
    expect(info()).toEqual([
      "info \n  go    ○ rebuilding (../app.go)...",
      "info   go    ✓ gen .gosolid/capabilities.gen.d.ts in Nms",
      "info   go    ✓ restarted in Nms",
    ]);
    await dev.close();
  });

  it("announces a rebuild only when it starts, so saves during a build don't interleave", async () => {
    const { deps, log, state } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    log.length = 0;

    let release: (() => void) | undefined;
    state.buildGate = new Promise((done) => {
      release = done;
    });
    dev.trigger("/app/a.go");
    await vi.waitFor(() => expect(log.filter((line) => line.startsWith("run go build"))).toHaveLength(1));
    // Rapid saves while that build is still running.
    dev.trigger("/app/b.go");
    dev.trigger("/app/c.go");
    await new Promise((done) => setTimeout(done, 20));
    dev.trigger("/app/d.go");
    await new Promise((done) => setTimeout(done, 20));
    expect(log.filter((line) => line.includes("rebuilding"))).toEqual(["info \n  go    ○ rebuilding (../a.go)..."]);

    state.buildGate = undefined;
    release?.();
    await dev.idle();
    const events = log.filter((line) => line.includes("rebuilding") || line.includes("restarted"));
    expect(events.map((line) => line.replace(/\d+(\.\d)?m?s/g, "Nms"))).toEqual([
      "info \n  go    ○ rebuilding (../a.go)...",
      "info   go    ✓ restarted in Nms",
      "info \n  go    ○ rebuilding (../b.go)...",
      "info   go    ✓ restarted in Nms",
    ]);
    await dev.close();
  });

  it("shows a custom codegen command's output", async () => {
    const { deps, log, state } = fakeDeps();
    state.genOutput = "made it\n";
    const dev = createGoDev(options({ gen: "make gen" }), deps);
    dev.trigger();
    await dev.idle();
    expect(log.find((line) => line.includes("codegen"))).toMatch(/^info {3}go {4}✓ codegen in \d+ms\n {8}│ made it$/);
    await dev.close();
  });

  it("runs gen, builds and starts the server with GOSOLID_DEV", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    const binary = join("/app", SERVER_BINARY);
    expect(log.filter((line) => !line.startsWith("info"))).toEqual([
      "run gosolid gen --pkg . --out /app/web/.gosolid/capabilities.gen.d.ts",
      `stopStale ${join("/app", PID_FILE)}`,
      `run go build -tags=gosolid_dev -ldflags=-s -w -o ${binary} .`,
      `start ${binary} --addr 127.0.0.1:8080`,
    ]);
    expect(started[0]?.cmd).toMatchObject({ cwd: "/app", env: { GOSOLID_DEV: "http://127.0.0.1:5174", GOSOLID_LOG_FORMAT: "json" }, pidFile: join("/app", PID_FILE) });
    await dev.close();
    expect(started[0]?.stopped).toBe(true);
  });

  it("links the dev binary without symbols or DWARF", async () => {
    const { deps } = fakeDeps();
    const run = vi.spyOn(deps, "run");
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    const build = run.mock.calls.map(([cmd]) => cmd).find((cmd) => cmd.command === "go" && cmd.args[0] === "build");
    // One argument, so no shell splits "-s -w".
    expect(build?.args.slice(0, 3)).toEqual(["build", "-tags=gosolid_dev", "-ldflags=-s -w"]);
    await dev.close();
  });

  it("runs gosolid gen on the package and into the file an object names", async () => {
    expect(await firstCommand({ pkg: "./webui" }, true)).toBe("run gosolid gen --pkg ./webui --out /app/web/.gosolid/capabilities.gen.d.ts");
    expect(await firstCommand({ out: "types/caps.gen.d.ts" }, false)).toBe(
      "run go run github.com/lunarhue/gosolid/go/cmd/gosolid gen --pkg cmd/api --out /app/web/types/caps.gen.d.ts",
    );

    const { deps, log, state } = fakeDeps();
    state.genOutput = "wrote /app/web/types/caps.gen.d.ts\n";
    const dev = createGoDev(options({ gen: { pkg: "./webui", out: "types/caps.gen.d.ts" } }), deps);
    expect(dev.matches("/app/web/types/caps.gen.d.ts")).toBe(false);
    dev.trigger();
    await dev.idle();
    expect(log.find((line) => line.includes("✓ gen "))?.replace(/\d+ms/, "Nms")).toBe("info   go    ✓ gen types/caps.gen.d.ts in Nms");
    await dev.close();
  });

  it.each([
    ["", "-tags=extra", "extra"],
    ["-mod=mod -tags=netgo", "-mod=mod -tags=netgo -tags=netgo,extra", "netgo,extra"],
    ["-tags=gosolid_dev", "-tags=gosolid_dev -tags=gosolid_dev,extra", "extra"],
    ["'-tags=a b' '-ldflags=-s -w'", "'-tags=a b' '-ldflags=-s -w' -tags=a,b,extra", "a,b,extra"],
  ])("passes the tags to gosolid gen and the build on top of GOFLAGS: %j", async (goflags, expected, built) => {
    for (const gosolid of [true, false]) {
      const { deps, log } = fakeDeps({ gosolid });
      const run = vi.spyOn(deps, "run");
      const dev = createGoDev(options({ tags: ["extra"], goflags }), deps);
      dev.trigger();
      await dev.idle();
      await dev.close();
      expect(run.mock.calls[0]?.[0]).toMatchObject({ command: gosolid ? "gosolid" : "go", cwd: "/app", env: { GOFLAGS: expected } });
      expect(log.some((line) => line.startsWith(`run go build -tags=gosolid_dev,${built} `))).toBe(true);
    }
  });

  it("leaves GOFLAGS alone without the tags option and for a custom command", async () => {
    for (const overrides of [{}, { goflags: "-tags=netgo" }, { gen: "make gen", tags: ["extra"] }]) {
      const { deps } = fakeDeps();
      const run = vi.spyOn(deps, "run");
      const dev = createGoDev(options(overrides), deps);
      dev.trigger();
      await dev.idle();
      await dev.close();
      expect(run.mock.calls[0]?.[0].env).toBeUndefined();
    }
  });

  it("indents a failed gen's output under the header in a gutter", async () => {
    const { deps, log } = fakeDeps();
    const failing: GoDevDeps = { ...deps, run: () => Promise.resolve({ code: 1, output: "gosolid gen: analyze ./webui:\n\twebui/app.go:12:3: undefined: Foo\n" }) };
    const dev = createGoDev(options({ gen: { pkg: "./webui" } }), failing);
    dev.trigger();
    await dev.idle();
    expect(log.find((line) => line.startsWith("error"))).toBe(
      "error   go    ✗ gosolid[GS409]: gen failed (exit 1)\n        │ gosolid gen: analyze ./webui:\n        │     webui/app.go:12:3: undefined: Foo",
    );
    await dev.close();
  });

  it("falls back to go run, a custom command, or no codegen", async () => {
    expect(await firstCommand(true, false)).toBe("run go run github.com/lunarhue/gosolid/go/cmd/gosolid gen --pkg cmd/api --out /app/web/.gosolid/capabilities.gen.d.ts");
    expect(await firstCommand("make gen", true)).toBe("run make gen");
    expect(await firstCommand(false, true)).toBe(`run go build -tags=gosolid_dev -ldflags=-s -w -o ${join("/app", SERVER_BINARY)} ./cmd/api`);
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
      "run gosolid gen --pkg . --out /app/web/.gosolid/capabilities.gen.d.ts",
      `run go build -tags=gosolid_dev -ldflags=-s -w -o ${join("/app", SERVER_BINARY)} .`,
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
    expect(log.slice(-2)).toEqual(["error   go    ✗ gosolid[GS409]: build failed (exit 1)\n        │ ./main.go:3:2: undefined: foo", "info   go    ○ the previous server keeps running"]);
    expect(started).toHaveLength(1);
    expect(started[0]?.stopped).toBe(false);

    state.buildFails = false;
    dev.trigger();
    await dev.idle();
    expect(started).toHaveLength(2);
    await dev.close();
  });

  it("stops a server an earlier run left behind once, before the first build", async () => {
    const { deps, log, state } = fakeDeps();
    state.stale = { outcome: "stopped", pid: 4242 };
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    dev.trigger();
    await dev.idle();
    expect(log.filter((line) => line.startsWith("stopStale"))).toHaveLength(1);
    expect(log).toContain("info   go    ○ stopped the server an earlier run left running (pid 4242)");
    await dev.close();
  });

  it("warns when the leftover server won't stop, and says nothing about a dead or foreign one", async () => {
    for (const [stale, want] of [
      [{ outcome: "stuck", pid: 7 }, ["warn   go    ✗ gosolid[GS415]: the server an earlier run left running (pid 7) didn't stop"]],
      [{ outcome: "dead", pid: 7 }, []],
      [{ outcome: "foreign", pid: 7 }, []],
    ] as const) {
      const { deps, log, state } = fakeDeps();
      state.stale = stale;
      const dev = createGoDev(options(), deps);
      dev.trigger();
      await dev.idle();
      expect(log.filter((line) => line.includes("earlier run"))).toEqual(want);
      await dev.close();
    }
  });

  it("reports a server that exits on its own", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options(), deps);
    dev.trigger();
    await dev.idle();
    started[0]?.exit(2);
    await vi.waitFor(() => expect(log).toContain("error   go    ✗ gosolid[GS410]: server exited with code 2, waiting for a change"));
    await dev.close();
  });

  it("only runs codegen with external set", async () => {
    const { deps, log, started } = fakeDeps();
    const dev = createGoDev(options({ external: "http://127.0.0.1:2345" }), deps);
    dev.trigger();
    await dev.idle();
    expect(log.filter((line) => !line.startsWith("info"))).toEqual(["run gosolid gen --pkg . --out /app/web/.gosolid/capabilities.gen.d.ts"]);
    expect(log.some((line) => line.includes("building"))).toBe(false);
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
      "/app/.gosolid/tmp/x.go",
      "/app/dist/z.go",
      "/app/.git/a.go",
      "/app/web/src/page.tsx",
      "/app/web/.gosolid/capabilities.gen.d.ts",
    ].filter((file) => dev.matches(file));
    expect(matched).toEqual(["/app/main.go", "/app/internal/x.go", "/app/templates/a/page.tmpl"]);
  });

  it("runs afterCycle after every cycle, built or not, before idle resolves", async () => {
    const { deps, state } = fakeDeps();
    const after = vi.fn<() => Promise<void>>(() => Promise.resolve());
    const dev = createGoDev({ ...options(), afterCycle: after }, deps);
    dev.trigger();
    await dev.idle();
    expect(after).toHaveBeenCalledTimes(1);
    state.buildFails = true;
    dev.trigger("/app/main.go");
    await dev.idle();
    expect(after).toHaveBeenCalledTimes(2);

    // A failing hook doesn't break the next cycle.
    after.mockImplementationOnce(() => Promise.reject(new Error("boom")));
    state.buildFails = false;
    dev.trigger();
    await dev.idle();
    dev.trigger();
    await dev.idle();
    expect(after).toHaveBeenCalledTimes(4);
    await dev.close();
  });
});

/** What `go env -json GOFLAGS` prints, after a toolchain download. */
const reported = (goflags: string) => `go: downloading go1.26.8 (linux/amd64)\n${JSON.stringify({ GOFLAGS: goflags }, null, "\t")}\n`;

describe("installGoDev", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("starts Go with Vite's real port, rebuilds on a .go change and stops Go on close", async () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    const { deps, log, started } = fakeDeps();
    const listeners = process.listeners("SIGTERM");
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
    installGoDev(server, resolveGoOptions(dir, {}, {}), deps);
    await server.listen();
    const address = server.httpServer?.address();
    if (address === null || address === undefined || typeof address === "string") throw new Error("Vite has no port");

    await vi.waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]?.cmd.env?.GOSOLID_DEV).toBe(`http://127.0.0.1:${address.port}`);

    server.watcher.emit("change", join(dir, "main.go"));
    server.watcher.emit("change", join(dir, "main_test.go"));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    expect(log.filter((line) => line.startsWith("run go build"))).toHaveLength(2);

    expect(process.listeners("SIGTERM").length).toBeGreaterThan(listeners.length);
    await server.close();
    expect(started.every((proc) => proc.stopped)).toBe(true);
    expect(process.listeners("SIGTERM")).toEqual(listeners);
  });

  it("lists the package graph of pkg and gen.pkg with the dev tags instead of watching go.dir", async () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    const { deps, log, started } = fakeDeps();
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
    const add = vi.spyOn(server.watcher, "add");
    installGoDev(server, resolveGoOptions(dir, { pkg: "cmd/api", tags: ["sqlite"], gen: { pkg: "webui" } }, {}), deps);
    await server.listen();
    await vi.waitFor(() => expect(started).toHaveLength(1));
    await vi.waitFor(() => expect(log.filter((line) => line.startsWith("run go list")).length).toBeGreaterThanOrEqual(2));
    expect(log.find((line) => line.startsWith("run go list"))).toBe("run go list -deps -e -json=Dir,Standard,Module,EmbedFiles,EmbedPatterns -tags=gosolid_dev,sqlite ./cmd/api ./webui");
    expect(add).not.toHaveBeenCalledWith(expect.arrayContaining([dir]));
    await server.close();
  });

  it.each([
    ["what go reports", () => Promise.resolve({ code: 0, output: reported("-mod=mod\n'-tags=saved more'") }), "-mod=mod\n'-tags=saved more'", "saved,more"],
    ["the environment when go env fails", () => Promise.resolve({ code: 1, output: "go: no\n" }), "-tags=process", "process"],
    ["the environment when go can't run", () => Promise.reject(new Error("no go")), "-tags=process", "process"],
  ])("asks go for GOFLAGS once and uses %s everywhere", async (_name, answer, goflags, tags) => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    const { deps, log, started } = fakeDeps();
    const fake = deps.run;
    const run = vi.spyOn(deps, "run").mockImplementation((cmd) => (cmd.args[0] === "env" ? answer() : fake(cmd)));
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
    installGoDev(server, resolveGoOptions(dir, { tags: ["extra"] }, { GOFLAGS: "-tags=process" }), deps);
    await server.listen();
    await vi.waitFor(() => expect(started).toHaveLength(1));
    server.watcher.emit("change", join(dir, "main.go"));
    await vi.waitFor(() => expect(started).toHaveLength(2));
    await server.close();

    const commands = run.mock.calls.map(([cmd]) => cmd);
    expect(commands.filter((cmd) => cmd.args[0] === "env")).toEqual([{ command: "go", args: ["env", "-json", "GOFLAGS"], cwd: dir }]);
    const gens = commands.filter((cmd) => cmd.command === "gosolid");
    expect(gens.map((cmd) => cmd.env)).toEqual(gens.map(() => ({ GOFLAGS: `${goflags} -tags=${tags},extra` })));
    const tagged = log.filter((line) => /^run go (build|list) /.test(line));
    expect(tagged.length).toBeGreaterThanOrEqual(4);
    expect(tagged.every((line) => line.includes(` -tags=gosolid_dev,${tags},extra `))).toBe(true);
  });

  it("starts nothing when Vite closes before go answers", async () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    const { deps, log } = fakeDeps();
    let answer: ((result: { code: number; output: string }) => void) | undefined;
    vi.spyOn(deps, "run").mockImplementationOnce(() => new Promise((done) => (answer = done)));
    const listeners = process.listeners("SIGTERM");
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
    installGoDev(server, resolveGoOptions(dir, {}, {}), deps);
    await server.listen();
    await vi.waitFor(() => expect(answer).toBeDefined());
    await server.close();
    answer?.({ code: 0, output: reported("") });
    await new Promise((done) => setTimeout(done, 20));
    expect(log).toEqual([]);
    expect(process.listeners("SIGTERM")).toEqual(listeners);
  });

  it("does nothing in middleware mode", async () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    const { deps, log } = fakeDeps();
    const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { middlewareMode: true, ws: false } });
    installGoDev(server, resolveGoOptions(dir, {}, {}), deps);
    expect(log).toEqual(["error   go    ✗ gosolid[GS412]: the go option needs Vite's own HTTP server, so it does nothing in middleware mode"]);
    await server.close();
  });
});

const hasGo = spawnSync("go", ["version"]).status === 0;

describe.skipIf(!hasGo || process.platform === "win32")("installGoDev with go", () => {
  it("rebuilds after an edit to a dependency in a folder named dist, not after build output", { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    vi.stubEnv("GOFLAGS", undefined);
    vi.stubEnv("GOWORK", "off");
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      mkdirSync(join(dir, "internal/dist"), { recursive: true });
      mkdirSync(join(dir, "dist"));
      writeFileSync(join(dir, "dist/ssr.js"), "1");
      writeFileSync(join(dir, "go.mod"), "module example.com/app\n\ngo 1.26\n");
      writeFileSync(join(dir, "main.go"), 'package main\n\nimport (\n\t"embed"\n\n\t"example.com/app/internal/dist"\n)\n\n//go:embed all:dist\nvar files embed.FS\n\nfunc main() { _, _ = files, dist.Value }\n');
      writeFileSync(join(dir, "internal/dist/dist.go"), 'package dist\n\nconst Value = "v1"\n');
      const errors: string[] = [];
      const { started, deps: fake } = fakeDeps();
      const real = nodeGoDeps({ info: () => undefined, warn: () => undefined, error: (line) => errors.push(line) });
      const run = vi.fn<GoDevDeps["run"]>(real.run);
      server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
      installGoDev(server, resolveGoOptions(dir, { gen: false }), { ...real, run, start: fake.start });
      await server.listen();
      // The first cycle's own go list has finished once it has run twice and settled.
      const lists = () => run.mock.calls.filter(([cmd]) => cmd.args[0] === "list").length;
      await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 50_000 });
      await vi.waitFor(() => expect(lists()).toBeGreaterThanOrEqual(2), { timeout: 10_000 });
      await Promise.all(run.mock.results.map((result) => result.value));
      await new Promise((done) => setTimeout(done, 300));

      writeFileSync(join(dir, "dist/ssr.js"), "2");
      await new Promise((done) => setTimeout(done, 500));
      expect(started).toHaveLength(1);

      writeFileSync(join(dir, "internal/dist/dist.go"), 'package dist\n\nconst Value = "v2"\n');
      await vi.waitFor(() => expect(started.length).toBeGreaterThanOrEqual(2), { timeout: 15_000 });
      expect(errors).toEqual([]);
    } finally {
      await server?.close();
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds with the tags go env -w saved", { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    vi.stubEnv("GOENV", join(dir, "goenv"));
    vi.stubEnv("GOFLAGS", undefined);
    vi.stubEnv("GOWORK", "off");
    try {
      writeFileSync(join(dir, "go.mod"), "module example.com/app\n\ngo 1.26\n");
      // Builds only with every tag, and Go rejects a GOFLAGS it can't split.
      writeFileSync(join(dir, "main.go"), "//go:build gosolid_dev && a && b && extra\n\npackage main\n\nfunc main() { select {} }\n");
      expect(spawnSync("go", ["env", "-w", "GOFLAGS='-tags=a b' '-ldflags=-s -w'"], { cwd: dir }).status).toBe(0);
      const errors: string[] = [];
      const { started, deps: fake } = fakeDeps();
      const deps: GoDevDeps = { ...nodeGoDeps({ info: () => undefined, warn: () => undefined, error: (line) => errors.push(line) }), start: fake.start };
      const server = await createServer({ root: dir, configFile: false, logLevel: "silent", server: { port: 0, host: "127.0.0.1", ws: false } });
      const gen = 'test -z "$GOFLAGS"';
      installGoDev(server, resolveGoOptions(dir, { tags: ["extra"], gen }), deps);
      await server.listen();
      await vi.waitFor(() => expect(started.length + errors.length).toBeGreaterThan(0), { timeout: 50_000 });
      await server.close();
      expect(errors).toEqual([]);
      expect(started).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32")("nodeGoDeps", () => {
  const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };

  it("runs a command, passes its environment and captures its output", async () => {
    const deps = nodeGoDeps(quiet);
    expect(await deps.run({ command: 'test "$X" = y && echo unchanged x.ts', args: [], cwd: tmpdir(), env: { X: "y" }, shell: true })).toEqual({
      code: 0,
      output: "unchanged x.ts\n",
    });
    expect(await deps.run({ command: "sh", args: ["-c", "echo oops >&2; exit 3"], cwd: tmpdir() })).toEqual({ code: 3, output: "oops\n" });
  });

  it("forwards the server's output and stops it with SIGTERM", async () => {
    const lines: string[] = [];
    const deps = nodeGoDeps({ ...quiet, info: (line) => lines.push(line) }, undefined, { timings: "summary", assets: false, browser: true, color: false });
    const proc = deps.start({ command: "sh", args: ["-c", `echo '{"level":"INFO","msg":"up"}'; exec sleep 30`], cwd: tmpdir() });
    await vi.waitFor(() => expect(lines).toEqual(["  go    INFO  up"]));
    await proc.stop(5000);
    expect(await proc.exited).toBeNull();
  });

  it("records the server's PID while it runs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-go-dev-"));
    try {
      const pidFile = join(dir, "server.pid");
      const deps = nodeGoDeps(quiet);
      const proc = deps.start({ command: "sh", args: ["-c", "exec sleep 30"], cwd: dir, pidFile });
      expect(JSON.parse(readFileSync(pidFile, "utf8"))).toEqual({ pid: expect.any(Number), binary: "sh" });
      await proc.stop(5000);
      expect(existsSync(pidFile)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("logs the server's plain stderr as errors under the go badge", async () => {
    const errors: string[] = [];
    const deps = nodeGoDeps({ ...quiet, error: (line) => errors.push(line) }, undefined, { timings: "summary", assets: false, browser: true, color: false });
    const proc = deps.start({ command: "sh", args: ["-c", "echo 'app: listen tcp 127.0.0.1:8080: bind: address already in use' >&2; exit 1"], cwd: tmpdir() });
    expect(await proc.exited).toBe(1);
    await vi.waitFor(() => expect(errors).toEqual(["  go    │ app: listen tcp 127.0.0.1:8080: bind: address already in use"]));
  });

  it("kills a server that ignores SIGTERM after the timeout", async () => {
    const lines: string[] = [];
    const deps = nodeGoDeps({ ...quiet, info: (line) => lines.push(line) });
    const proc = deps.start({ command: "sh", args: ["-c", `trap '' TERM; echo ready; while :; do sleep 1; done`], cwd: tmpdir() });
    await vi.waitFor(() => expect(lines).toEqual(["  go    │ ready"]));
    const before = Date.now();
    await proc.stop(200);
    expect(Date.now() - before).toBeGreaterThanOrEqual(150);
    expect(await proc.exited).toBeNull();
  });
});
