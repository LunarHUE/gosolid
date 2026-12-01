import { expect, test, type Page } from "@playwright/test";

/** Waits until the client entry has hydrated the page. */
async function hydrated(page: Page): Promise<void> {
  await page.locator("html[data-hydrated=true]").waitFor({ state: "attached" });
}

/** Records every /_data request the page makes from now on. */
function dataRequests(page: Page): string[] {
  const paths: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/_data") paths.push(url.searchParams.get("path") ?? "");
  });
  return paths;
}

/** Records full page loads from now on. */
function documentRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") urls.push(request.url());
  });
  return urls;
}

/** Tags the page view's heading, so a later check can tell it wasn't rendered again. */
async function markHeading(page: Page): Promise<void> {
  await page.locator("main h1").evaluate((h1) => h1.setAttribute("data-mark", "kept"));
}

const peek = (page: Page, index: number) => page.locator(`aside.peek[data-peek="${index}"]`);

test("a cold load with ?p= server-renders the page and the peek", async ({ request }) => {
  const response = await request.get("/?p=/machines/m1");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
  expect(html).toMatch(/<h1[^>]*>Fleet<\/h1>/);
  expect(html).toMatch(/<aside[^>]*data-peek="0"[^>]*data-width="md"[^>]*aria-label="Machine"/);
  expect(html).toMatch(/<h1[^>]*class="hostname"[^>]*>m1\.lab\.example<\/h1>/);
});

test("stacked peeks all server-render, and unsafe ?p= values are dropped", async ({ request }) => {
  const stacked = await (await request.get("/alerts?p=/machines/m1&p=/alerts/a1")).text();
  expect(stacked).toMatch(/<h1[^>]*>Alerts<\/h1>/);
  expect(stacked).toMatch(/data-peek="0"/);
  expect(stacked).toMatch(/<aside[^>]*data-peek="1"[^>]*data-width="sm"/);
  expect(stacked).toMatch(/<h1[^>]*class="message"[^>]*>Disk 95% full<\/h1>/);

  for (const bad of ["//evil.example/x", "https://evil.example/", "/machines/../alerts"]) {
    const html = await (await request.get(`/?p=${encodeURIComponent(bad)}`)).text();
    expect(html).not.toContain("data-peek=");
  }
});

test("a cold load with ?p= hydrates both views without /_data", async ({ page }) => {
  const data = dataRequests(page);
  await page.goto("/?p=/machines/m1");
  await hydrated(page);
  await expect(page.locator("main h1")).toHaveText("Fleet");
  await expect(peek(page, 0).locator("h1.hostname")).toHaveText("m1.lab.example");
  // Solid context reaches the page inside the peek.
  await expect(peek(page, 0).locator("section.machine")).toHaveAttribute("data-in-peek", "true");
  await expect(page).toHaveTitle("Fleet | peek-graphql");
  expect(data).toEqual([]);
});

test("peek links open, stack and close peeks over the page", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  await markHeading(page);
  const documents = documentRequests(page);

  await page.getByRole("link", { name: "m1.lab.example" }).click();
  await expect(page).toHaveURL(/\/\?p=\/machines\/m1$/);
  await expect(peek(page, 0).locator("h1.hostname")).toHaveText("m1.lab.example");

  // A peek link inside a peek stacks another one.
  await peek(page, 0).getByRole("link", { name: "Disk 95% full" }).click();
  await expect(page).toHaveURL(/\/\?p=\/machines\/m1&p=\/alerts\/a1$/);
  await expect(peek(page, 1).locator("h1.message")).toHaveText("Disk 95% full");

  await peek(page, 1).getByRole("button", { name: "Close peek" }).click();
  await expect(page).toHaveURL(/\/\?p=\/machines\/m1$/);
  await expect(peek(page, 1)).toHaveCount(0);

  // Back undoes the close, and Forward closes it again.
  await page.goBack();
  await expect(peek(page, 1).locator("h1.message")).toHaveText("Disk 95% full");
  await page.goForward();
  await expect(peek(page, 1)).toHaveCount(0);

  await peek(page, 0).getByRole("button", { name: "Close peek" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("aside.peek")).toHaveCount(0);

  // The page behind the peeks was never rendered again or reloaded.
  await expect(page.locator("main h1")).toHaveAttribute("data-mark", "kept");
  expect(documents).toEqual([]);
});

test("promoting a cold-loaded peek to the page makes no /_data request", async ({ page }) => {
  await page.goto("/?p=/machines/m1");
  await hydrated(page);
  const data = dataRequests(page);

  await peek(page, 0).getByRole("button", { name: "Open as page" }).click();
  await expect(page).toHaveURL(/\/machines\/m1$/);
  await expect(page.locator("aside.peek")).toHaveCount(0);
  await expect(page.locator("main h1.hostname")).toHaveText("m1.lab.example");
  await expect(page.locator("main section.machine")).toHaveAttribute("data-in-peek", "false");
  await expect(page).toHaveTitle("Machine m1 | peek-graphql");
  expect(data).toEqual([]);
});

test("promoting a peek opened in the app reuses its data", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  const documents = documentRequests(page);
  const data = dataRequests(page);

  await page.getByRole("link", { name: "m2.lab.example" }).click();
  await expect(peek(page, 0).locator("h1.hostname")).toHaveText("m2.lab.example");
  expect(data).toEqual(["/machines/m2"]);

  await peek(page, 0).getByRole("button", { name: "Open as page" }).click();
  await expect(page).toHaveURL(/\/machines\/m2$/);
  await expect(page.locator("main h1.hostname")).toHaveText("m2.lab.example");
  expect(data).toEqual(["/machines/m2"]);
  expect(documents).toEqual([]);
});

test("a polled peek updates the same machine in the page behind it", async ({ page }) => {
  await page.goto("/?p=/machines/m1");
  await hydrated(page);
  const row = page.locator('tr[data-machine="m1"] td.cpu');
  const inPeek = peek(page, 0).locator("span.cpu");
  const before = await inPeek.textContent();
  await expect(row).toHaveText(before ?? "");

  await peek(page, 0).getByLabel("Live").check();
  // The cpu moves every two seconds, and the peek polls every two.
  await expect(inPeek).not.toHaveText(before ?? "", { timeout: 10_000 });
  // The fleet query wasn't loaded again: the adapter's cache carried the new value over.
  await expect.poll(async () => (await row.textContent()) === (await inPeek.textContent())).toBe(true);
});
