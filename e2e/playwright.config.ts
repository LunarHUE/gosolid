import { availableParallelism } from "node:os";
import { defineConfig, devices } from "@playwright/test";

// E2E_BASE_URL points the suite at a server that is already running, such as
// a compiled example binary. Without it, the smoke spec skips its tests.
const baseURL = process.env["E2E_BASE_URL"];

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
  reporter: [["list"], ...(process.env["CI"] === undefined ? [] : [["html", { open: "never" }] as const])],
  use: { ...devices[browsers[browser]], ...(baseURL === undefined ? {} : { baseURL }), trace: "retain-on-failure" },
});
