import { get } from "node:http";
import { expect, test } from "@playwright/test";
import { hydrated, SESSION_COOKIE, signIn } from "../support.ts";

interface Chunk {
  readonly at: number;
  readonly text: string;
}

/** GETs `url` and records when each chunk of the body arrived. */
function chunksOf(url: string, cookie: string): Promise<{ readonly status: number; readonly chunks: readonly Chunk[] }> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const request = get(url, { headers: { cookie } }, (response) => {
      const chunks: Chunk[] = [];
      response.setEncoding("utf8");
      response.on("data", (text: string) => chunks.push({ at: Date.now() - start, text }));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, chunks }));
      response.on("error", reject);
    });
    request.on("error", reject);
  });
}

test("a cold load streams the shell before the slow loader finishes", async ({ baseURL }) => {
  const { status, chunks } = await chunksOf(`${baseURL}/machines/m1`, `${SESSION_COOKIE}=ada`);
  expect(status).toBe(200);
  const shell = chunks.findIndex((chunk) => chunk.text.includes("m1.lab.example"));
  const metrics = chunks.findIndex((chunk) => chunk.text.includes('class="metrics"'));
  expect(shell).toBeGreaterThanOrEqual(0);
  expect(metrics).toBeGreaterThan(shell);
  // The shell carries the fast loader's data and the slow one's fallback.
  const head = chunks
    .slice(0, shell + 1)
    .map((chunk) => chunk.text)
    .join("");
  expect(head).toContain("Loading metrics");
  expect(head).not.toContain('class="metrics"');
  // The slow loader takes 800ms, so its fragment comes well after the shell.
  expect((chunks[metrics]?.at ?? 0) - (chunks[shell]?.at ?? 0)).toBeGreaterThan(400);
  expect(chunks.map((chunk) => chunk.text).join("")).toContain("</html>");
});

test("a cold load hydrates without asking /_data", async ({ page, context, baseURL }) => {
  await signIn(context, baseURL ?? "", "ada");
  const dataRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/_data") dataRequests.push(request.url());
  });
  await page.goto("/machines/m1");
  await hydrated(page);
  await expect(page.locator(".metrics")).toHaveText(/CPU \d+%, memory \d+%/);
  await expect(page.locator("h1.hostname")).toHaveText("m1.lab.example");
  await expect(page).toHaveTitle("m1.lab.example");

  // Hydrated: a client-side navigation works, and only it asks /_data.
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  await expect(page.locator("ul.machines li")).toHaveCount(40);
  expect(dataRequests.map((url) => new URL(url).searchParams.get("path"))).toEqual(["/machines"]);
});

test("the head export sets the title on the server and on navigation", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("SolidGo basic");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "The smallest SolidGo app.");
  await hydrated(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveTitle("Sign in");
  await expect(page.locator('meta[name="description"]')).toHaveCount(0);
});
