import { expect, test } from "@playwright/test";
import { hasMark, hydrated, markWindow, ndjson, signIn } from "../support.ts";

test("a cold load without a session gets a 302 to the login page", async ({ request }) => {
  const response = await request.get("/machines/m1", { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  expect(response.headers()["location"]).toBe("/login?next=%2Fmachines%2Fm1");
});

test("signing in through the form lands on the page that asked", async ({ page }) => {
  await page.goto("/machines/m2");
  await expect(page).toHaveURL(/\/login\?next=%2Fmachines%2Fm2$/);
  await hydrated(page);
  await page.getByRole("button", { name: "Sign in as bob" }).click();
  await expect(page).toHaveURL(/\/machines\/m2$/);
  await expect(page.locator("h1.hostname")).toHaveText("m2.lab.example");
  await expect(page.locator(".viewer strong")).toHaveText("bob");
});

test("an SPA navigation without a session follows the redirect frame", async ({ page }) => {
  await page.goto("/");
  await hydrated(page);
  await markWindow(page);
  const data = page.waitForResponse((response) => new URL(response.url()).searchParams.get("path") === "/machines");
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  expect((await data).status()).toBe(200);
  await expect(page).toHaveURL(/\/login\?next=%2Fmachines$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(await hasMark(page)).toBe(true);
  // What the router read: middleware's redirect frame alone, with nothing
  // that names the route it denied.
  expect(await ndjson(page, "/machines")).toEqual([{ type: "redirect", location: "/login?next=%2Fmachines" }]);
});

test("a cold load of a forbidden route gets 403", async ({ context, baseURL, request }) => {
  await signIn(context, baseURL ?? "", "bob");
  const response = await context.request.get("/admin", { maxRedirects: 0 });
  expect(response.status()).toBe(403);
  // An admin gets the page.
  const admin = await request.get("/admin", { headers: { cookie: "basic_session=ada" } });
  expect(admin.status()).toBe(200);
  expect(await admin.text()).toContain("accounts");
  // The admin layout's audit middleware runs inside the group's auth, though
  // its name sorts first: it saw the viewer, and never ran for bob.
  expect(admin.headers()["x-audit"]).toBe("admin:ada");
  expect(response.headers()["x-audit"]).toBeUndefined();
});

test("an SPA navigation to a forbidden route gets a 403 status frame", async ({ page, context, baseURL }) => {
  await signIn(context, baseURL ?? "", "bob");
  await page.goto("/machines");
  await hydrated(page);
  await markWindow(page);
  const data = page.waitForResponse((response) => new URL(response.url()).searchParams.get("path") === "/admin");
  await page.getByRole("link", { name: "Admin" }).click();
  expect((await data).status()).toBe(200);
  await expect(page.getByRole("alert")).toHaveText("403: you can't open this page.");
  await expect(page).toHaveURL(/\/admin$/);
  // The status takes the page's place, so URL, title and content agree.
  await expect(page.getByRole("heading", { name: "Machines" })).toHaveCount(0);
  await expect(page.locator("main .authed .blocked")).toBeVisible();
  await expect(page).toHaveTitle("403");
  expect(await hasMark(page)).toBe(true);
  // The next navigation clears it.
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  await expect(page.locator("ul.machines li")).toHaveCount(40);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await ndjson(page, "/admin")).toEqual([{ type: "status", status: 403 }]);
});
