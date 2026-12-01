import { availableParallelism } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// Runs against the compiled binary: `bun run build:app` first. E2E_BASE_URL
// points the suite at a server that is already running instead.
const port = Number(process.env["E2E_PORT"] ?? 8788);
const baseURL = process.env["E2E_BASE_URL"] ?? `http://127.0.0.1:${port}`;
const server = join(import.meta.dirname, "..", "bin", process.platform === "win32" ? "server.exe" : "server");

export default defineConfig({
  testDir: ".",
  outputDir: "test-results",
  fullyParallel: true,
  workers: Math.max(1, Math.floor(availableParallelism() / 2)),
  forbidOnly: process.env["CI"] !== undefined,
  retries: process.env["CI"] === undefined ? 0 : 1,
  reporter: [["list"], ...(process.env["CI"] === undefined ? [] : [["html", { open: "never", outputFolder: "playwright-report" }] as const])],
  use: { ...devices["Desktop Chrome"], baseURL, trace: "retain-on-failure" },
  ...(process.env["E2E_BASE_URL"] === undefined
    ? {
        webServer: {
          command: `${server} --addr 127.0.0.1:${port}`,
          url: baseURL,
          reuseExistingServer: process.env["CI"] === undefined,
        },
      }
    : {}),
});
