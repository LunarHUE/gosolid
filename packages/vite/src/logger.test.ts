import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createBuilder, createServer, type Logger } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { solidgo } from "./index.js";
import {
  createSolidGoLogger,
  formatGoLine,
  formatMs,
  formatStep,
  resolveLogOptions,
  type LogTimings,
  type ResolvedLogOptions,
} from "./logger.js";

const plain = (overrides: Partial<ResolvedLogOptions> = {}): ResolvedLogOptions => ({ timings: "summary", assets: false, color: false, ...overrides });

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
    expect(text(ssr)).toBe("  GET  /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)");
  });

  it("formats /_data with its middleware", () => {
    expect(text(data)).toBe("  DATA /machines/m2 200 in 14ms (auth: 1ms, data: 13ms)");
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
    expect(formatGoLine(forbidden, plain())).toEqual({ level: "warn", text: "  DATA /admin 403 in 1ms (auth: 403)" });
    const redirect = record({
      kind: "ssr",
      method: "GET",
      path: "/settings",
      status: 302,
      total_ms: 1,
      middleware: [{ name: "auth", ms: 0.4, outcome: "redirect", location: "/login?next=/settings" }],
    });
    expect(text(redirect)).toBe("  GET  /settings 302 in 1ms (auth: -> /login?next=/settings)");
    expect(text(redirect, plain({ timings: "render" }))).toBe("  GET  /settings 302 in 1ms (auth: -> /login?next=/settings)");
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
    expect(text(two)).toBe("  GET  / 200 in 20ms (middleware: 3ms, render: 16ms)");
    expect(text(two, plain({ timings: "detailed" }))).toBe("  GET  / 200 in 20ms (auth: 1ms, org: 2ms, render: 16ms)");
  });

  it.each<[LogTimings, string, string]>([
    ["render", "  GET  /machines/m1 200 in 814ms (render: 812ms)", "  DATA /machines/m2 200 in 14ms (data: 13ms)"],
    ["summary", "  GET  /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)", "  DATA /machines/m2 200 in 14ms (auth: 1ms, data: 13ms)"],
    [
      "detailed",
      "  GET  /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)",
      "  DATA /machines/m2 200 in 14ms (auth: 1ms, summary: 12ms, logs: timeout, data: 13ms)",
    ],
    ["off", "  GET  /machines/m1 200 in 814ms", "  DATA /machines/m2 200 in 14ms"],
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
      expect(text(line, plain({ assets: true }))).toBe(`  GET  ${path} 200 in 2ms`);
    }
  });

  it("marks an aborted request and colors the status", () => {
    const aborted = record({ kind: "ssr", method: "GET", path: "/", status: 500, total_ms: 3, aborted: true, level: "ERROR" });
    expect(formatGoLine(aborted, plain())).toEqual({ level: "error", text: "  GET  / 500 in 3ms (aborted)" });
    expect(text(ssr, plain({ color: true }))).toBe(
      "  \u001B[1mGET \u001B[0m /machines/m1 \u001B[32m200\u001B[0m in 814ms \u001B[2m(compile: 1ms, shell: 9ms, render: 812ms)\u001B[0m",
    );
  });
});

describe("formatGoLine other records", () => {
  it("formats ssr ready as a step", () => {
    expect(text(JSON.stringify({ level: "INFO", msg: "ssr ready", routes: 6, ms: 38.2 }))).toBe("  ✓ ssr ready 6 routes in 38ms");
  });

  it("formats other records as message and key=value pairs", () => {
    expect(formatGoLine(`{"time":"x","level":"INFO","msg":"listening","addr":"http://127.0.0.1:8080","n":1}`, plain())).toEqual({
      level: "info",
      text: "    listening addr=http://127.0.0.1:8080 n=1",
    });
    expect(formatGoLine(`{"level":"WARN","msg":"slow","sql":"select 1"}`, plain())).toEqual({ level: "warn", text: `  ⚠ slow sql="select 1"` });
    expect(formatGoLine(`{"level":"ERROR","msg":"boom"}`, plain())).toEqual({ level: "error", text: "  ⨯ boom" });
  });

  it("passes plain text, panics and compiler errors through untouched", () => {
    for (const line of ["panic: oops", "goroutine 1 [running]:", "./main.go:12:2: undefined: foo", "[1,2]", "2026/12/01 05:06:42 INFO listening"]) {
      expect(formatGoLine(line, plain({ color: true }))).toEqual({ level: "info", text: line });
    }
  });
});

describe("resolveLogOptions", () => {
  it("fills in defaults and reads the environment", () => {
    expect(resolveLogOptions({}, {}, true)).toEqual({ timings: "summary", assets: false, color: true });
    expect(resolveLogOptions({ timings: "detailed", assets: true }, {}, false)).toEqual({ timings: "detailed", assets: true, color: false });
    expect(resolveLogOptions({ timings: "detailed" }, { SOLIDGO_LOG_TIMINGS: "off" }, true).timings).toBe("off");
    expect(resolveLogOptions({ timings: "render" }, { SOLIDGO_LOG_TIMINGS: "bogus" }, true).timings).toBe("render");
    expect(resolveLogOptions({}, { NO_COLOR: "1" }, true).color).toBe(false);
  });
});

describe("formatStep and formatMs", () => {
  it("formats steps and durations", () => {
    expect(formatStep("go build", ".solidgo/tmp/server", 412.4, { color: false })).toBe("  ✓ go build .solidgo/tmp/server in 412ms");
    expect(formatStep("codegen", "", 5, { color: false })).toBe("  ✓ codegen in 5ms");
    expect(formatMs(0.4)).toBe("0ms");
    expect(formatMs(1534)).toBe("1.5s");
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

describe("createSolidGoLogger", () => {
  it("drops the module runner's connected message", () => {
    const { logger, lines } = recordingLogger();
    const wrapped = createSolidGoLogger(logger);
    wrapped.info("connected.", { timestamp: true, environment: "(ssr)" });
    wrapped.info("connected.");
    wrapped.info("page reload src/app.tsx", { environment: "(client)" });
    wrapped.warn("careful");
    expect(lines).toEqual(["info connected.", "info page reload src/app.tsx", "warn careful"]);
  });

  it("is what the plugin installs unless the app has its own", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const server = await createServer({ root: tmpdir(), configFile: false, plugins: [solidgo()], server: { middlewareMode: true, ws: false } });
      server.config.logger.info("connected.", { environment: "(ssr)" });
      server.config.logger.info("hello");
      expect(log.mock.calls.map((call) => String(call[0]))).toEqual(["hello"]);
      await server.close();
    } finally {
      log.mockRestore();
    }
    const { logger } = recordingLogger();
    const server = await createServer({ root: tmpdir(), configFile: false, customLogger: logger, plugins: [solidgo()], server: { middlewareMode: true, ws: false } });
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
    const dir = mkdtempSync(join(tmpdir(), "solidgo-logger-"));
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
    const builder = await createBuilder({ root: dir, configFile: false, customLogger: logger, plugins: [solidgo({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" })] });
    await builder.buildApp();
    expect(existsSync(join(dir, "dist/ssr.js"))).toBe(true);
    expect(lines.filter((line) => line.includes("MISSING_NAME_OPTION_FOR_IIFE_EXPORT"))).toEqual([]);
  });
});
