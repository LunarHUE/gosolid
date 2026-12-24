// Helpers the specs share: where the example binary is, how to start one
// of its servers by hand, and how to sign in.
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { join } from "node:path";
import { expect, type BrowserContext, type Page } from "@playwright/test";

/** The binary `gosolid build` writes for examples/basic. */
export const BASIC_BINARY = join(import.meta.dirname, "..", "examples", "basic", "bin", process.platform === "win32" ? "server.exe" : "server");

/** The binary `bun run build:app` writes for examples/tailwind. */
export const TAILWIND_BINARY = join(import.meta.dirname, "..", "examples", "tailwind", "bin", process.platform === "win32" ? "server.exe" : "server");

/** The same server built with -tags gosolid_dev, for the Vite dev server specs. */
export const TAILWIND_DEV_BINARY = join(import.meta.dirname, "..", "examples", "tailwind", "bin", process.platform === "win32" ? "dev-server.exe" : "dev-server");

/** The session cookie examples/basic reads. */
export const SESSION_COOKIE = "basic_session";

/** Signs `context` in as `viewer` ("ada" is an admin, "bob" isn't) without going through the form. */
export async function signIn(context: BrowserContext, baseURL: string, viewer: "ada" | "bob"): Promise<void> {
  await context.addCookies([{ name: SESSION_COOKIE, value: viewer, url: baseURL }]);
}

/** Marks the page's window, so a later check can tell a full page load (which drops the mark) from an SPA one. */
export async function markWindow(page: Page): Promise<void> {
  await page.evaluate(() => Object.assign(window, { __gosolidMark: true }));
}

/** Whether the mark from markWindow is still there. */
export function hasMark(page: Page): Promise<boolean> {
  return page.evaluate(() => "__gosolidMark" in window);
}

/** One line of a /_data stream. */
export interface Frame {
  readonly type: string;
  readonly key?: string;
  readonly [field: string]: unknown;
}

/** GETs /_data for `path` with the page's cookies and parses its NDJSON frames. */
export async function ndjson(page: Page, path: string): Promise<Frame[]> {
  const response = await page.request.get(`/_data?path=${encodeURIComponent(path)}`);
  expect(response.headers()["content-type"]).toBe("application/x-ndjson; charset=utf-8");
  return (await response.text())
    .trim()
    .split("\n")
    .map((line) => {
      const frame: unknown = JSON.parse(line);
      if (!isFrame(frame)) throw new Error(`not a /_data frame: ${line}`);
      return frame;
    });
}

function isFrame(value: unknown): value is Frame {
  return typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
}

/** Waits until the client entry has hydrated the page. */
export async function hydrated(page: Page): Promise<void> {
  await page.locator("html[data-hydrated=true]").waitFor({ state: "attached" });
}

/** A TCP port nothing listens on right now. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("no port"));
      });
    });
  });
}

/** A server binary started by a spec. */
export interface StartedServer {
  readonly url: string;
  /** What it has logged so far. */
  output(): string;
  stop(): Promise<void>;
}

/** One examples/basic server started by a spec, for tests that restart it. */
export type BasicServer = StartedServer;

/** Starts examples/basic on `port` and waits until it answers. */
export function startBasic(port: number, env: Readonly<Record<string, string>> = {}): Promise<BasicServer> {
  return startBinary(BASIC_BINARY, port, "/login", env);
}

/** Starts `binary` with `--addr` on `port` and waits until `ready` answers 2xx. */
export async function startBinary(binary: string, port: number, ready: string, env: Readonly<Record<string, string>> = {}): Promise<StartedServer> {
  const child: ChildProcess = spawn(binary, ["--addr", `127.0.0.1:${port}`], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let output = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (output += chunk));
  const url = `http://127.0.0.1:${port}`;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const deadline = Date.now() + 10_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`${binary} exited with ${child.exitCode}`);
    try {
      const response = await fetch(`${url}${ready}`);
      if (response.ok) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      child.kill();
      throw new Error(`${binary} didn't answer on ${url}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return {
    url,
    output: () => output,
    async stop() {
      child.kill("SIGTERM");
      await exited;
    },
  };
}
