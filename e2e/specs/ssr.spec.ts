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
  const violations: string[] = [];
  page.on("console", (message) => {
    if (/content.security.policy/i.test(message.text())) violations.push(message.text());
  });
  const response = await page.goto("/machines/m1");
  const policy = response?.headers()["content-security-policy"];
  expect(policy).toMatch(/script-src 'nonce-[A-Za-z0-9]+' 'strict-dynamic'/);
  await hydrated(page);
  await expect(page.locator(".metrics")).toHaveText(/CPU \d+%, memory \d+%/);
  await expect(page.locator("h1.hostname")).toHaveText("m1.lab.example");
  await expect(page).toHaveTitle("m1.lab.example");

  // Hydrated: a client-side navigation works, and only it asks /_data.
  await page.getByRole("link", { name: "Machines", exact: true }).click();
  await expect(page.locator("ul.machines li")).toHaveCount(40);
  expect(dataRequests.map((url) => new URL(url).searchParams.get("path"))).toEqual(["/machines"]);
  // The policy also held for the chunks that navigation imported.
  expect(violations).toEqual([]);
});

test("every script in the streamed page carries that response's nonce", async ({ request }) => {
  const nonces: string[] = [];
  for (let load = 0; load < 2; load++) {
    const response = await request.get("/machines/m1", { headers: { cookie: `${SESSION_COOKIE}=ada` } });
    const nonce = /'nonce-([^']+)'/.exec(response.headers()["content-security-policy"] ?? "")?.[1] ?? "";
    expect(nonce).not.toBe("");
    const scripts = (await response.text()).match(/<script\b[^>]*>/gi) ?? [];
    // The bootstrap, the entry and the streamed metrics.
    expect(scripts.length).toBeGreaterThanOrEqual(3);
    for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
    nonces.push(nonce);
  }
  expect(nonces[0]).not.toBe(nonces[1]);
});

test("the head export sets the title on the server and on navigation", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("GoSolid basic");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "The smallest GoSolid app.");
  await hydrated(page);
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveTitle("Sign in");
  await expect(page.locator('meta[name="description"]')).toHaveCount(0);
});

test("pages render in standards mode", async ({ page, request }) => {
  expect((await (await request.get("/login")).text()).startsWith("<!DOCTYPE html>")).toBe(true);
  await page.goto("/");
  expect(await page.evaluate(() => document.compatMode)).toBe("CSS1Compat");
});

test("a cold load preloads the entry's and the route's chunks", async ({ baseURL, request }) => {
  const html = await (await request.get(`${baseURL}/machines/m1`, { headers: { cookie: `${SESSION_COOKIE}=ada` } })).text();
  // Vite serves modules one by one in dev, so only a build has chunks to preload.
  test.skip(html.includes('name="gosolid-build-id" content="dev"'), "Needs a production build.");
  const preloads = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map((match) => match[1] ?? "");
  // The entry, the shared chunks it imports, and the route's layouts and page,
  // all hashed and under /_client/.
  expect(preloads.length).toBeGreaterThan(3);
  for (const href of preloads) expect(href).toMatch(/^\/_client\/assets\/[\w-]+-[\w-]{8}\.js$/);
  const entry = /<script type="module" src="([^"]+)"/.exec(html)?.[1];
  expect(preloads).toContain(entry);
});

test("a path no route matches gets the not-found page with 404", async ({ page }) => {
  const response = await page.goto("/no/such/page");
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
  await expect(page).toHaveTitle("Not found");
  await hydrated(page);
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "GoSolid basic" })).toBeVisible();
});
