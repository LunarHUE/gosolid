import { expect, test } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBasic, type BasicServer } from "../support.ts";

// Simulates a deploy: the page loads from one build, then the server comes
// back on the same port reporting another build ID. The next /_data answer
// carries the new X-Build-ID, and the client loads the page in full.
test.skip(process.env["E2E_BASE_URL"] !== undefined, "Starts its own servers, so it needs the local binary.");

let server: BasicServer | undefined;
test.afterEach(async () => {
  await server?.stop();
  server = undefined;
});

test("a /_data answer from another build loads the page in full", async ({ page }) => {
  const port = await freePort();
  server = await startBasic(port, { BUILD_ID: "build-a" });
  await page.goto(`${server.url}/`);
  await hydrated(page);
  await expect(page.locator('meta[name="solidgo-build-id"]')).toHaveAttribute("content", "build-a");
  await markWindow(page);

  await server.stop();
  server = await startBasic(port, { BUILD_ID: "build-b" });

  const data = page.waitForResponse((response) => new URL(response.url()).pathname === "/_data");
  const reload = page.waitForRequest((request) => request.resourceType() === "document" && new URL(request.url()).pathname === "/login");
  await page.getByRole("link", { name: "Sign in" }).click();
  expect((await data).headers()["x-build-id"]).toBe("build-b");
  await reload;
  await expect(page).toHaveURL(`${server.url}/login`);
  await expect(page.locator('meta[name="solidgo-build-id"]')).toHaveAttribute("content", "build-b");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await hasMark(page)).toBe(false);
});
