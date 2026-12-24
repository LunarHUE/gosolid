import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, signIn, startBasic, type BasicServer } from "../support.ts";

// The rewrites README.md lists: the server renders the target, and the
// browser goes on from the URL it kept.
test.skip(process.env["E2E_BASE_URL"] !== undefined, "Starts its own servers, so it needs the local binary.");

let server: BasicServer | undefined;
test.beforeAll(async () => {
  server = await startBasic(await freePort(), {
    REWRITES: "/machines=/machines?utm_source=qr /machines/m1=/machines/m2 /machines/newest=/machines/m40",
  });
});
test.afterAll(async () => {
  await server?.stop();
});

/** Opens `path` signed in, and records the paths it asks `/_data` for. */
async function open(page: Page, path: string): Promise<{ readonly url: string; readonly html: string; readonly data: (string | null)[] }> {
  const url = server?.url ?? "";
  await signIn(page.context(), url, "ada");
  const data: (string | null)[] = [];
  page.on("request", (request) => {
    const target = new URL(request.url());
    if (target.pathname === "/_data") data.push(target.searchParams.get("path"));
  });
  const response = await page.goto(url + path);
  expect(response?.status()).toBe(200);
  const html = (await response?.text()) ?? "";
  await hydrated(page);
  return { url, html, data };
}

test("a rewrite nothing on the page reads keeps the page and its data", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { url, data } = await open(page, "/machines");
  await expect(page.locator(".count")).toHaveText("40 shown");
  await page.getByRole("link", { name: "Online", exact: true }).click();
  await expect(page).toHaveURL(`${url}/machines?status=online`);
  await expect(page.locator(".count")).toHaveText("27 shown");
  expect(data).toEqual([]);
  expect(errors).toEqual([]);
});

test("a link to the page itself takes the browser's path on hydration", async ({ page }) => {
  const { url, html, data } = await open(page, "/machines/m1");
  expect(html).toContain('href="/machines/m2#metrics"');
  const link = page.getByRole("link", { name: "Link to metrics" });
  await expect(link).toHaveAttribute("href", "/machines/m1#metrics");
  // The loader reads the param, so the page ends up as the browser's path too.
  await expect(page.locator("h1.hostname")).toHaveText("m1.lab.example");
  expect(data).toEqual(["/machines/m1"]);

  await link.click();
  await expect(page).toHaveURL(`${url}/machines/m1#metrics`);
  await expect(link).toHaveAttribute("href", "/machines/m1#metrics");
});

test("an alias the loader doesn't know loses the page the server sent", async ({ page }) => {
  const { url, html, data } = await open(page, "/machines/newest");
  expect(html).toContain("m40.lab.example");
  await expect(page.locator("h1.hostname")).toHaveCount(0);
  await expect(page).toHaveURL(`${url}/machines/newest`);
  expect(data).toEqual(["/machines/newest"]);
});
