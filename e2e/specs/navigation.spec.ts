import { expect, test } from "@playwright/test";
import { hasMark, hydrated, markWindow, ndjson, signIn } from "../support.ts";

test.beforeEach(async ({ context, baseURL }) => {
  await signIn(context, baseURL ?? "", "ada");
});

test("links navigate over /_data NDJSON without a full page load", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  await markWindow(page);
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });

  const data = page.waitForResponse((response) => new URL(response.url()).pathname === "/_data");
  await page.getByRole("link", { name: "Open m1" }).click();
  const response = await data;
  expect(new URL(response.url()).searchParams.get("path")).toBe("/machines/m1");
  expect(response.headers()["content-type"]).toBe("application/x-ndjson; charset=utf-8");

  await expect(page).toHaveURL(/\/machines\/m1$/);
  await expect(page.locator("h1.hostname")).toHaveText("m1.lab.example");
  await expect(page.locator(".metrics")).toBeVisible();
  await expect(page).toHaveTitle("m1.lab.example");
  expect(await hasMark(page)).toBe(true);
  expect(documents).toEqual([]);
});

test("/_data streams a route's data as NDJSON frames", async ({ page }) => {
  // The browser doesn't keep the body of the stream the router read, so
  // read the same stream here.
  const frames = await ndjson(page, "/machines/m1");
  expect(frames[0]).toMatchObject({ type: "match", route: "/machines/[id]", params: { id: "m1" } });
  expect(frames.at(-1)).toEqual({ type: "done" });
  const data = frames.filter((frame) => frame.type === "data");
  expect(data.map((frame) => frame.key ?? "").toSorted((a, b) => a.localeCompare(b))).toEqual(["machine", "metrics"]);
  expect(data.find((frame) => frame.key === "machine")).toMatchObject({ ok: true, data: { id: "m1", hostname: "m1.lab.example" } });
});

test("a route's search schema and a component's search param filter the list", async ({ page }) => {
  await page.goto("/machines?status=offline");
  await hydrated(page);
  await expect(page.locator(".count")).toHaveText("13 shown");
  await markWindow(page);

  await page.getByRole("link", { name: "Online", exact: true }).click();
  await expect(page).toHaveURL(/\/machines\?status=online$/);
  await expect(page.locator(".count")).toHaveText("27 shown");

  // useSearchParam writes ?q= in place, keeping ?status=.
  await page.getByLabel("Name").fill("m1");
  await expect(page).toHaveURL(/\/machines\?status=online&q=m1$/);
  await expect(page.locator(".count")).toHaveText("8 shown");

  // A value the schema rejects reads as its default.
  await page.goto("/machines?status=bogus&q=m4");
  await expect(page.locator(".count")).toHaveText("2 shown");
  await expect(page.getByLabel("Name")).toHaveValue("m4");
  await hydrated(page);
  await page.getByLabel("Name").fill("");
  await expect(page).toHaveURL(/\/machines\?status=bogus$/);
  await expect(page.locator(".count")).toHaveText("40 shown");
});

test("Back restores the scroll position the page left", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/machines");
  await hydrated(page);
  await markWindow(page);
  const target = page.getByRole("link", { name: "m30.lab.example" });
  await target.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 100));
  const saved = await page.evaluate(() => window.scrollY);
  expect(saved).toBeGreaterThan(500);

  await target.click();
  await expect(page.locator("h1.hostname")).toHaveText("m30.lab.example");
  // A push starts at the top.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.goBack();
  await expect(page.locator("ul.machines li")).toHaveCount(40);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(saved);
  expect(await hasMark(page)).toBe(true);
});
