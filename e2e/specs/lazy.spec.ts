import { expect, test } from "@playwright/test";
import { hydrated } from "../support.ts";

test("a cold load renders a lazy() component, links its files once and hydrates it", async ({ page, request }) => {
  // More than one request, since the server keeps a loaded component.
  for (let load = 0; load < 3; load++) {
    const response = await request.get("/about");
    expect(response.status()).toBe(200);
    const html = await response.text();
    expect(html).toMatch(/<button[^>]*class="counter"[^>]*>/);
    const links = [...html.matchAll(/<link rel="(?:modulepreload|stylesheet)" href="([^"]+)"/g)].map((match) => match[1] ?? "");
    expect(links.filter((href) => /\/Counter-[\w-]+\.js$/.test(href))).toHaveLength(1);
    expect(links.filter((href) => /\/Counter-[\w-]+\.css$/.test(href))).toHaveLength(1);
    expect(new Set(links).size).toBe(links.length);
  }

  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
  });
  await page.goto("/about");
  await hydrated(page);
  const counter = page.locator("button.counter");
  await expect(counter).toHaveCount(1);
  await expect(counter).toHaveCSS("font-variant-numeric", "tabular-nums");
  await expect(async () => {
    await counter.click();
    await expect(counter).not.toHaveText("Count 3", { timeout: 100 });
  }).toPass();
  await page.reload();
  await hydrated(page);
  await expect(counter).toHaveText("Count 3");
  expect(problems).toEqual([]);
});
