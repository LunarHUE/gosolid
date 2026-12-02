import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBuilder, createServer, type Logger } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { gosolid } from "./index.js";
import {
  createGoSolidLogger,
  formatBlock,
  formatBrowserLog,
  formatGoLine,
  formatDone,
  formatEvent,
  formatMs,
  formatViteMessage,
  resolveLogOptions,
  type LogTimings,
  type ResolvedLogOptions,
} from "./logger.js";

const plain = (overrides: Partial<ResolvedLogOptions> = {}): ResolvedLogOptions => ({ timings: "summary", assets: false, browser: true, color: false, ...overrides });

const record = (fields: Record<string, unknown>): string => JSON.stringify({ time: "2026-12-01T00:00:00Z", level: "INFO", msg: "request", ...fields });

const ssr = record({
  kind: "ssr",
  method: "GET",
  path: "/machines/m1",
  route: "machine",
  pattern: "/machines/{id}",
  status: 200,
  bytes: 900,
  total_ms: 814.2,
  compile_ms: 1.1,
  shell_ms: 9.4,
  render_ms: 812,
});

const data = record({
  kind: "data",
  method: "GET",
  path: "/machines/m2",
  status: 200,
  total_ms: 14,
  middleware_ms: 1,
  data_ms: 13,
  middleware: [{ name: "auth", ms: 1, outcome: "next" }],
  loaders: [
    { key: "summary", capability: "machine.get", ms: 12, ok: true },
    { key: "logs", capability: "logs.list", ms: 3, ok: false, code: "timeout" },
  ],
});

const text = (line: string, options = plain()): string | undefined => formatGoLine(line, options)?.text;

describe("formatGoLine requests", () => {
  it("formats a page render", () => {
    expect(text(ssr)).toBe("  http  GET   /machines/m1   200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)");
  });

  it("formats /_data with its middleware", () => {
    expect(text(data)).toBe("  http  DATA  /machines/m2   200 in 14ms  (auth: 1ms, data: 13ms)");
  });

  it("names a middleware stop", () => {
    const forbidden = record({
      kind: "data",
      method: "GET",
      path: "/admin",
      status: 403,
      total_ms: 1,
      middleware: [{ name: "auth", ms: 0.4, outcome: "status", status: 403 }],
      level: "WARN",
    });
    expect(formatGoLine(forbidden, plain())).toEqual({ level: "warn", text: "  http  DATA  /admin         403 in 1ms   (auth: 403)" });
    const redirect = record({
      kind: "ssr",
      method: "GET",
      path: "/settings",
      status: 302,
      total_ms: 1,
      middleware: [{ name: "auth", ms: 0.4, outcome: "redirect", location: "/login?next=/settings" }],
    });
    expect(text(redirect)).toBe("  http  GET   /settings      302 in 1ms   (auth: -> /login?next=/settings)");
    expect(text(redirect, plain({ timings: "render" }))).toBe("  http  GET   /settings      302 in 1ms   (auth: -> /login?next=/settings)");
  });

  it("sums several middlewares in summary and lists them in detailed", () => {
    const two = record({
      kind: "ssr",
      method: "GET",
      path: "/",
      status: 200,
      total_ms: 20,
      middleware_ms: 3,
      render_ms: 16,
      middleware: [
        { name: "auth", ms: 1, outcome: "next" },
        { name: "org", ms: 2, outcome: "next" },
      ],
    });
    expect(text(two)).toBe("  http  GET   /              200 in 20ms  (middleware: 3ms, render: 16ms)");
    expect(text(two, plain({ timings: "detailed" }))).toBe("  http  GET   /              200 in 20ms  (auth: 1ms, org: 2ms, render: 16ms)");
  });

  it.each<[LogTimings, string, string]>([
    ["render", "  http  GET   /machines/m1   200 in 814ms (render: 812ms)", "  http  DATA  /machines/m2   200 in 14ms  (data: 13ms)"],
    [
      "summary",
      "  http  GET   /machines/m1   200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)",
      "  http  DATA  /machines/m2   200 in 14ms  (auth: 1ms, data: 13ms)",
    ],
    [
      "detailed",
      "  http  GET   /machines/m1   200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)",
      "  http  DATA  /machines/m2   200 in 14ms  (auth: 1ms, summary: 12ms, logs: timeout, data: 13ms)",
    ],
    ["off", "  http  GET   /machines/m1   200 in 814ms", "  http  DATA  /machines/m2   200 in 14ms"],
  ])("timings %s", (timings, page, stream) => {
    expect(text(ssr, plain({ timings }))).toBe(page);
    expect(text(data, plain({ timings }))).toBe(stream);
  });

  it("hides asset requests unless assets is on", () => {
    for (const [kind, path] of [
      ["asset", "/_client/assets/app.js"],
      ["http", "/@vite/client"],
      ["http", "/src/app.tsx"],
      ["http", "/node_modules/.vite/deps/solid.js"],
    ]) {
      const line = record({ kind, method: "GET", path, status: 200, total_ms: 2 });
      expect(formatGoLine(line, plain())).toBeUndefined();
      expect(text(line, plain({ assets: true }))).toBe(`  http  GET   ${String(path).padEnd(14)} 200 in 2ms`);
    }
  });

  it("marks an aborted request and colors the badge and status by class", () => {
    const aborted = record({ kind: "ssr", method: "GET", path: "/", status: 500, total_ms: 3, aborted: true, level: "ERROR" });
    expect(formatGoLine(aborted, plain())).toEqual({ level: "error", text: "  http  GET   /              500 in 3ms   (aborted)" });
    expect(text(ssr, plain({ color: true }))).toBe(
      "  \u001B[32mhttp\u001B[0m  \u001B[1mGET\u001B[0m   /machines/m1   \u001B[32m200\u001B[0m in 814ms \u001B[2m(compile: 1ms, shell: 9ms, render: 812ms)\u001B[0m",
    );
    const red = text(aborted, plain({ color: true }));
    expect(red?.startsWith("  \u001B[31mhttp\u001B[0m ")).toBe(true);
    expect(red).toContain("\u001B[31m500\u001B[0m");
    const redirect = record({ kind: "ssr", method: "GET", path: "/", status: 302, total_ms: 1 });
    const yellow = text(redirect, plain({ color: true }));
    expect(yellow?.startsWith("  \u001B[33mhttp\u001B[0m ")).toBe(true);
    expect(yellow).toContain("\u001B[33m302\u001B[0m");
  });
});

/** A JS console record as the QuickJS engine logs it. */
const js = (level: string, message: string, extra = {}): string => JSON.stringify({ time: "x", level, msg: "js console", message, source: "ssr", ...extra });

describe("formatGoLine other records", () => {
  it("formats ssr ready under the ssr badge", () => {
    expect(text(JSON.stringify({ level: "INFO", msg: "ssr ready", routes: 6, ms: 38.2 }))).toBe("  ssr   ✓ ready 6 routes in 38ms");
  });

  it("formats JS console records under the ssr badge", () => {
    expect(formatGoLine(js("INFO", "hello world"), plain())).toEqual({ level: "info", text: "  ssr   LOG   hello world" });
    expect(formatGoLine(js("WARN", "deprecated prop used"), plain())).toEqual({ level: "warn", text: "  ssr   WARN  deprecated prop used" });
    expect(formatGoLine(js("ERROR", "boom", { route: "home" }), plain())).toEqual({ level: "error", text: "  ssr   ERROR boom  route=home" });
    expect(text(js("INFO", "hi"), plain({ color: true }))).toBe("  \u001B[35mssr\u001B[0m   \u001B[2mLOG\u001B[0m   hi");
  });

  it("formats other records under the go badge with level, message and key=value pairs", () => {
    expect(formatGoLine(`{"time":"x","level":"INFO","msg":"listening","addr":"http://127.0.0.1:8080","build":"dev"}`, plain())).toEqual({
      level: "info",
      text: "  go    INFO  listening  addr=http://127.0.0.1:8080 build=dev",
    });
    expect(formatGoLine(`{"level":"WARN","msg":"slow","sql":"select 1"}`, plain())).toEqual({ level: "warn", text: `  go    WARN  slow  sql="select 1"` });
    expect(formatGoLine(`{"level":"ERROR","msg":"boom"}`, plain())).toEqual({ level: "error", text: "  go    ERROR boom" });
    expect(formatGoLine(`{"level":"INFO+2","msg":"loud"}`, plain())).toEqual({ level: "info", text: "  go    INFO  loud" });
    expect(text(`{"level":"WARN","msg":"slow","n":1}`, plain({ color: true }))).toBe(
      "  \u001B[34mgo\u001B[0m    \u001B[33mWARN\u001B[0m  slow  \u001B[2mn=1\u001B[0m",
    );
  });

  it("styles Go's plain log format", () => {
    expect(formatGoLine("2026/12/01 05:06:42 INFO listening addr=http://127.0.0.1:8080 build=dev", plain())).toEqual({
      level: "info",
      text: "  go    INFO  listening  addr=http://127.0.0.1:8080 build=dev",
    });
    expect(formatGoLine("2026/12/01 05:06:42 WARN telling Vite the server is up err=refused", plain())).toEqual({
      level: "warn",
      text: "  go    WARN  telling Vite the server is up  err=refused",
    });
    expect(text("2026/12/01 05:06:42.123456 hello from log.Printf")).toBe("  go    LOG   hello from log.Printf");
  });

  it("puts plain stdout lines under the go badge with a dim gutter", () => {
    for (const line of ["hello from fmt.Println", "./main.go:12:2: undefined: foo", "[1,2]"]) {
      expect(formatGoLine(line, plain())).toEqual({ level: "info", text: `  go    │ ${line}` });
    }
    expect(formatGoLine("hi", plain({ color: true }))?.text).toBe("  \u001B[34mgo\u001B[0m    \u001B[2m│\u001B[0m hi");
  });

  it("logs plain stderr lines, such as a bind failure or a panic, as errors with a red gutter", () => {
    expect(formatGoLine("peek-graphql: listen tcp 127.0.0.1:8080: bind: address already in use", plain(), "stderr")).toEqual({
      level: "error",
      text: "  go    │ peek-graphql: listen tcp 127.0.0.1:8080: bind: address already in use",
    });
    const panic = ["panic: oops", "", "goroutine 1 [running]:", "main.main()", "\t/app/main.go:12 +0x1d"];
    expect(panic.filter((line) => line !== "").map((line) => formatGoLine(line, plain(), "stderr")?.text)).toEqual([
      "  go    │ panic: oops",
      "  go    │ goroutine 1 [running]:",
      "  go    │ main.main()",
      "  go    │     /app/main.go:12 +0x1d",
    ]);
    expect(formatGoLine("panic: oops", plain({ color: true }), "stderr")?.text).toBe("  \u001B[34mgo\u001B[0m    \u001B[31m│\u001B[0m panic: oops");
    // JSON records keep their own level whichever stream they come on.
    expect(formatGoLine(`{"level":"INFO","msg":"up"}`, plain(), "stderr")).toEqual({ level: "info", text: "  go    INFO  up" });
  });
});

describe("resolveLogOptions", () => {
  it("fills in defaults and reads the environment", () => {
    expect(resolveLogOptions({}, {}, true)).toEqual({ timings: "summary", assets: false, browser: true, color: true });
    expect(resolveLogOptions({ timings: "detailed", assets: true, browser: "errors" }, {}, false)).toEqual({
      timings: "detailed",
      assets: true,
      browser: "errors",
      color: false,
    });
    expect(resolveLogOptions({ browser: false }, {}, false).browser).toBe(false);
    expect(resolveLogOptions({ timings: "detailed" }, { GOSOLID_LOG_TIMINGS: "off" }, true).timings).toBe("off");
    expect(resolveLogOptions({ timings: "render" }, { GOSOLID_LOG_TIMINGS: "bogus" }, true).timings).toBe("render");
    expect(resolveLogOptions({}, { NO_COLOR: "1" }, true).color).toBe(false);
  });
});

describe("formatEvent, formatDone and formatMs", () => {
  it("aligns every source badge to four characters", () => {
    expect(formatDone("vite", "ready", 567, { color: false })).toBe("  vite  ✓ ready in 567ms");
    expect(formatEvent("go", "○", "building .gosolid/tmp/server...", { color: false })).toBe("  go    ○ building .gosolid/tmp/server...");
    expect(formatDone("go", "gen unchanged", 18, { color: false })).toBe("  go    ✓ gen unchanged in 18ms");
    expect(formatEvent("go", "✗", "build failed", { color: true })).toBe("  \u001B[34mgo\u001B[0m    \u001B[31m✗\u001B[0m \u001B[31mbuild failed\u001B[0m");
    expect(formatEvent("go", "✓", "ready", { color: true })).toBe("  \u001B[34mgo\u001B[0m    \u001B[32m✓\u001B[0m ready");
    expect(formatMs(0.4)).toBe("0ms");
    expect(formatMs(1534)).toBe("1.5s");
  });
});

describe("formatBlock", () => {
  it("indents each line to the mark column behind a gutter", () => {
    const output = "# example.com/app\r\n./main.go:3:2: undefined: foo\n\n\t./main.go:4:1: too many errors\n\n";
    expect(formatBlock(output, "error", { color: false })).toBe(
      "\n        │ # example.com/app\n        │ ./main.go:3:2: undefined: foo\n        │\n        │     ./main.go:4:1: too many errors",
    );
    expect(formatEvent("go", "✗", "build failed", { color: false }) + formatBlock("./main.go:3:2: undefined: foo", "error", { color: false })).toBe(
      "  go    ✗ build failed\n        │ ./main.go:3:2: undefined: foo",
    );
  });

  it("paints the gutter, not the text: red for errors, dim otherwise", () => {
    expect(formatBlock("./main.go:3:2: x", "error", { color: true })).toBe("\n        \u001B[31m│\u001B[0m ./main.go:3:2: x");
    expect(formatBlock("made it", "info", { color: true })).toBe("\n        \u001B[2m│\u001B[0m made it");
  });

  it("returns nothing for empty output", () => {
    expect(formatBlock("", "error", { color: false })).toBe("");
    expect(formatBlock("\n  \n", "info", { color: false })).toBe("");
  });
});

const browserLine = (payload: unknown, overrides: Partial<ResolvedLogOptions> = {}) => formatBrowserLog(payload, plain(overrides));

describe("formatBrowserLog", () => {

  it("formats each console level under the web badge", () => {
    expect(browserLine({ level: "log", message: "clicked machine m1" })).toEqual({ level: "info", text: "  web   LOG   clicked machine m1" });
    expect(browserLine({ level: "info", message: "ready" })).toEqual({ level: "info", text: "  web   INFO  ready" });
    expect(browserLine({ level: "warn", message: "hydration mismatch on <span>" })).toEqual({ level: "warn", text: "  web   WARN  hydration mismatch on <span>" });
    expect(browserLine({ level: "error", message: "TypeError: cannot read properties of undefined" })).toEqual({
      level: "error",
      text: "  web   ERROR TypeError: cannot read properties of undefined",
    });
  });

  it("indents a stack under the message and colors the badge", () => {
    expect(browserLine({ level: "error", message: "Uncaught Error: boom\n    at a (x.ts:1:1)\r\n    at b (y.ts:2:2)\n" })?.text).toBe(
      "  web   ERROR Uncaught Error: boom\n                  at a (x.ts:1:1)\n                  at b (y.ts:2:2)",
    );
    expect(browserLine({ level: "warn", message: "careful" }, { color: true })?.text).toBe("  \u001B[33mweb\u001B[0m   \u001B[33mWARN\u001B[0m  careful");
  });

  it("cuts very long messages", () => {
    const line = browserLine({ level: "log", message: "x".repeat(20_000) })?.text ?? "";
    expect(line.length).toBeLessThan(8100);
    expect(line.endsWith("x…")).toBe(true);
  });

  it("follows the browser option", () => {
    expect(browserLine({ level: "log", message: "hi" }, { browser: "errors" })).toBeUndefined();
    expect(browserLine({ level: "info", message: "hi" }, { browser: "errors" })).toBeUndefined();
    expect(browserLine({ level: "warn", message: "hi" }, { browser: "errors" })?.level).toBe("warn");
    expect(browserLine({ level: "error", message: "hi" }, { browser: "errors" })?.level).toBe("error");
    expect(browserLine({ level: "error", message: "hi" }, { browser: false })).toBeUndefined();
  });

  it("drops malformed payloads", () => {
    for (const payload of [undefined, null, "log", 3, [], {}, { level: "log" }, { message: "hi" }, { level: "debug", message: "hi" }, { level: "log", message: 1 }, { level: "toString", message: "hi" }]) {
      expect(browserLine(payload)).toBeUndefined();
    }
  });
});

describe("formatViteMessage", () => {
  const off = { color: false };
  it("restyles the startup banner and HMR lines", () => {
    expect(formatViteMessage("info", "\n  \u001B[32m\u001B[1mVITE\u001B[22m v8.3.8\u001B[39m  \u001B[2mready in \u001B[0m\u001B[1m567\u001B[22m ms\u001B[22m\n", { clear: true }, off)).toBe(
      "\n  vite  ✓ ready in 567ms",
    );
    expect(formatViteMessage("info", "\u001B[32mhmr update \u001B[39m\u001B[2m/src/routes/page.tsx, /src/app.css\u001B[22m", { timestamp: true, environment: "(client)" }, off)).toBe(
      "  vite  ↻ hmr  src/routes/page.tsx, src/app.css",
    );
    expect(formatViteMessage("info", "page reload src/app.tsx", { timestamp: true }, off)).toBe("  vite  ↻ reload src/app.tsx");
  });

  it("swaps the timestamp for the badge and leaves untimed or multi-line messages alone", () => {
    expect(formatViteMessage("info", "server restarted.", { timestamp: true }, off)).toBe("  vite  server restarted.");
    expect(formatViteMessage("warn", "careful", { timestamp: true }, off)).toBe("  vite  WARN  careful");
    expect(formatViteMessage("error", "broke", { timestamp: true }, off)).toBe("  vite  ERROR broke");
    expect(formatViteMessage("info", "  ➜  Local:   http://localhost:5173/", undefined, off)).toBeUndefined();
    expect(formatViteMessage("warn", "line one\nline two", { timestamp: true }, off)).toBeUndefined();
  });
});

/** A Vite logger that records every message. */
function recordingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const logger: Logger = {
    hasWarned: false,
    info: (msg) => {
      lines.push(`info ${msg}`);
    },
    warn: (msg) => {
      lines.push(`warn ${msg}`);
    },
    warnOnce: (msg) => {
      lines.push(`warn ${msg}`);
    },
    error: (msg) => {
      lines.push(`error ${msg}`);
    },
    clearScreen: () => undefined,
    hasErrorLogged: () => false,
  };
  return { logger, lines };
}

describe("createGoSolidLogger", () => {
  it("drops the module runner's connected message", () => {
    const { logger, lines } = recordingLogger();
    const wrapped = createGoSolidLogger(logger, { color: false });
    wrapped.info("connected.", { timestamp: true, environment: "(ssr)" });
    wrapped.info("connected.");
    wrapped.info("page reload src/app.tsx", { timestamp: true, environment: "(client)" });
    wrapped.warn("careful");
    wrapped.warn("careful", { timestamp: true });
    expect(lines).toEqual(["info connected.", "info   vite  ↻ reload src/app.tsx", "warn careful", "warn   vite  WARN  careful"]);
  });

  it("is what the plugin installs unless the app has its own", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const server = await createServer({ root: tmpdir(), configFile: false, plugins: [gosolid()], server: { middlewareMode: true, ws: false } });
      server.config.logger.info("connected.", { environment: "(ssr)" });
      server.config.logger.info("hello");
      expect(log.mock.calls.map((call) => String(call[0]))).toEqual(["hello"]);
      await server.close();
    } finally {
      log.mockRestore();
    }
    const { logger } = recordingLogger();
    const server = await createServer({ root: tmpdir(), configFile: false, customLogger: logger, plugins: [gosolid()], server: { middlewareMode: true, ws: false } });
    expect(server.config.logger).toBe(logger);
    await server.close();
  });
});

describe("ssr build warnings", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("builds an entry with exports without MISSING_NAME_OPTION_FOR_IIFE_EXPORT", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-logger-"));
    root = dir;
    const files = {
      "src/entry-server.ts": `export const version = 1;\n(globalThis as Record<string, unknown>).__render = () => "ok";\n`,
      "src/entry-client.ts": `console.log("hi");\n`,
    };
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    const { logger, lines } = recordingLogger();
    const builder = await createBuilder({ root: dir, configFile: false, customLogger: logger, plugins: [gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" })] });
    await builder.buildApp();
    expect(existsSync(join(dir, "dist/ssr.js"))).toBe(true);
    expect(lines.filter((line) => line.includes("MISSING_NAME_OPTION_FOR_IIFE_EXPORT"))).toEqual([]);
  });
});
