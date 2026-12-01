import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";
import { BASIC_BINARY } from "./support.ts";

// The suite drives the compiled examples/basic binary. Build it first with
// `bun run e2e` from the repo root, or `bun run --cwd examples/basic build:app`.
// E2E_BASE_URL points the suite at a server that is already running instead,
// and then Playwright starts none.
const port = Number(process.env["E2E_PORT"] ?? 8787);
const baseURL = process.env["E2E_BASE_URL"] ?? `http://127.0.0.1:${port}`;

// E2E_BROWSER runs the suite in another browser. Unset or empty, it is Chromium.
const browsers = { chromium: "Desktop Chrome", firefox: "Desktop Firefox", webkit: "Desktop Safari" } as const;
const isBrowser = (name: string): name is keyof typeof browsers => Object.hasOwn(browsers, name);
const browser = process.env["E2E_BROWSER"] || "chromium";
if (!isBrowser(browser)) {
  throw new Error(`E2E_BROWSER is ${browser}. Use one of ${Object.keys(browsers).join(", ")}.`);
}

export default defineConfig({
  testDir: "specs",
  fullyParallel: true,
  // Playwright's default counts every core of the host, which in a container
  // can be far more than the container may use. This counts the usable ones.
  workers: Math.max(1, Math.floor(availableParallelism() / 2)),
  forbidOnly: process.env["CI"] !== undefined,
  retries: process.env["CI"] === undefined ? 0 : 1,
  reporter: [["list"], ...(process.env["CI"] === undefined ? [] : [["html", { open: "never" }] as const])],
  use: { ...devices[browsers[browser]], baseURL, trace: "retain-on-failure" },
  ...(process.env["E2E_BASE_URL"] === undefined
    ? {
        webServer: {
          command: `${BASIC_BINARY} --addr 127.0.0.1:${port}`,
          url: `${baseURL}/login`,
          reuseExistingServer: process.env["CI"] === undefined,
          stdout: "pipe",
          stderr: "pipe",
        },
      }
    : {}),
});
