import { expect, test } from "@playwright/test";
import { hasMark, hydrated, markWindow, signIn } from "../support.ts";

test.beforeEach(async ({ page, context, baseURL }) => {
  await signIn(context, baseURL ?? "", "ada");
  await page.goto("/machines");
  await hydrated(page);
  await markWindow(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByLabel("Email").fill("grace@example.com");
  await expect(page.locator(".state")).toHaveText("Unsaved changes");
});

test("useBeforeLeave asks before a link leaves a dirty form", async ({ page }) => {
  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole("link", { name: "Home" }).click();
  await expect.poll(() => asked).toEqual(["Discard your unsaved changes?"]);
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel("Email")).toHaveValue("grace@example.com");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "GoSolid basic" })).toBeVisible();
  expect(await hasMark(page)).toBe(true);
});

test("a refused Back is rolled back", async ({ page }) => {
  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.goBack();
  await expect.poll(() => asked).toEqual(["Discard your unsaved changes?"]);
  // history.go(1) puts the entry back.
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel("Email")).toHaveValue("grace@example.com");

  page.once("dialog", (dialog) => void dialog.accept());
  await page.goBack();
  await expect(page).toHaveURL(/\/machines$/);
  await expect(page.locator("ul.machines li")).toHaveCount(40);
  expect(await hasMark(page)).toBe(true);
});

test("a saved form leaves without asking", async ({ page }) => {
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator(".state")).toHaveText("Saved");
  page.on("dialog", (dialog) => {
    throw new Error(`unexpected dialog: ${dialog.message()}`);
  });
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page).toHaveURL(/\/$/);
});
