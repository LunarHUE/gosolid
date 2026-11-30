import { expect, test } from "@playwright/test";

// Runs against a server started outside Playwright, such as a compiled
// example binary. The suite will build and start those itself once the
// examples exist.
test.skip(process.env["E2E_BASE_URL"] === undefined, "Set E2E_BASE_URL to a running SolidGo server.");

test("the index route renders on a cold load", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);
  await expect(page.locator("body")).not.toBeEmpty();
});
