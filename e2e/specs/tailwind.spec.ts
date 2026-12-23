// examples/tailwind: Tailwind v4's stylesheet reaches the browser and styles
// the server-rendered page, from the production binary and from Vite's dev
// server. These specs start their own servers; the config's webServer is
// examples/basic.
import { spawn, type ChildProcess } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, TAILWIND_BINARY, TAILWIND_DEV_BINARY, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

// Values from Tailwind's default theme and the example's @theme block.
async function expectStyled(page: Page, heading = "30px"): Promise<void> {
  await expect(page.locator("main")).toHaveCSS("max-width", "1024px");
  await expect(page.locator("h1").first()).toHaveCSS("font-size", heading);
  await expect(page.locator("h1").first()).toHaveCSS("font-weight", "700");
  await expect(page.locator("header").first()).toHaveCSS("border-bottom-width", "1px");
}

test.describe("production binary", () => {
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    server = await startBinary(TAILWIND_BINARY, await freePort(), "/");
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  const url = (path: string): string => `${server?.url ?? ""}${path}`;

  test("links the hashed stylesheet, served immutable", async ({ page, request }) => {
    const response = await request.get(url("/"));
    const html = await response.text();
    const href = /<link rel="stylesheet" href="(\/_client\/assets\/[^"]+\.css)"/.exec(html)?.[1];
    expect(href).toBeDefined();
    const css = await request.get(url(href ?? ""));
    expect(css.status()).toBe(200);
    expect(css.headers()["content-type"]).toBe("text/css; charset=utf-8");
    expect(css.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
    const body = await css.text();
    expect(body).toContain(".rounded-xl{");
    expect(body).toContain("--color-brand-600:");

    // Styled before any script runs.
    await page.route("**/*.js", (route) => route.abort());
    await page.goto(url("/"));
    await expectStyled(page);
    await expect(page.locator(".stat-card").first()).toHaveCSS("border-top-left-radius", "12px");
  });

  test("keeps styles across SPA navigations and filters in Go", async ({ page }) => {
    await page.goto(url("/"));
    await hydrated(page);
    await markWindow(page);
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(page).toHaveURL(/\/items$/);
    await expectStyled(page);
    await expect(page.getByRole("link", { name: "Projects", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("link", { name: "Projects", exact: true })).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator(".item-row")).toHaveCount(8);

    await page.getByRole("link", { name: "paused", exact: true }).click();
    await expect(page).toHaveURL(/status=paused/);
    await expect(page.locator(".item-row")).toHaveCount(2);
    await expect(page.getByRole("link", { name: "paused", exact: true })).toHaveCSS("background-color", /oklch\(0\.51 0\.21 265/);

    await page.getByRole("link", { name: "all", exact: true }).click();
    await expect(page).toHaveURL(/status=all/);
    await expect(page.locator(".item-row")).toHaveCount(8);
    await page.getByPlaceholder("Search projects").fill("registry");
    await page.getByRole("button", { name: "Search" }).click();
    await expect(page).toHaveURL(/q=registry/);
    await expect(page.locator(".item-row")).toHaveCount(1);
    await expect(page.locator(".item-row")).toContainText("Harbor");
    expect(await hasMark(page)).toBe(true);
  });

  test("streams the slow loader and swaps in the client-only time", async ({ page }) => {
    await page.goto(url("/items/atlas"));
    await expect(page.locator(".item-name")).toHaveText("Atlas");
    await expect(page.locator(".activity li")).toHaveCount(3);
    await hydrated(page);
    // local-time.client.tsx only runs in the browser.
    await expect(page.locator("header .local-time")).toHaveAttribute("datetime", "2026-11-28T09:14:00Z");
  });

  test("answers 404 with the not-found page for an unknown project", async ({ page }) => {
    const data: string[] = [];
    const errors: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/_data")) data.push(request.url());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    const response = await page.goto(url("/items/nope"));
    expect(response?.status()).toBe(404);
    expect(await response?.text()).toContain("Page not found");
    await hydrated(page);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page).toHaveTitle("Not found");
    await expect(page.locator(".workspace-name")).toHaveText("Acme Platform");
    expect(data).toEqual([]);
    expect(errors).toEqual([]);

    // The layout is live, and the router moves on from here.
    await markWindow(page);
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await expect(page.locator(".item-row")).toHaveCount(8);
    expect(await hasMark(page)).toBe(true);
  });

  test("shows the not-found page when a navigation finds no project", async ({ page }) => {
    await page.goto(url("/items/atlas"));
    await hydrated(page);
    await page.locator("main").evaluate((main) => {
      const link = Object.assign(document.createElement("a"), { href: "/items/nope", id: "bad", textContent: "bad" });
      main.append(link);
    });
    await page.locator("#bad").click();
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator(".item-name")).toHaveCount(0);
    await expect(page.locator(".workspace-name")).toHaveText("Acme Platform");
  });

  test("styles the not-found page inside the layout", async ({ page }) => {
    const response = await page.goto(url("/nowhere"));
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await expect(page.locator(".workspace-name")).toHaveText("Acme Platform");
    await expectStyled(page, "36px");
  });
});

test.describe("vite dev server", () => {
  test.describe.configure({ mode: "serial" });

  let vite: ChildProcess | undefined;
  let go: StartedServer | undefined;
  let base = "";

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    const [vitePort, goPort] = await Promise.all([freePort(), freePort()]);
    base = `http://127.0.0.1:${vitePort}`;
    // Vite proxies to a Go server it doesn't run, and Go reads routes.json
    // and ssr.js from Vite.
    vite = spawn(join(EXAMPLE, "node_modules", ".bin", "vite"), ["--port", String(vitePort), "--strictPort", "--host", "127.0.0.1"], {
      cwd: EXAMPLE,
      env: { ...process.env, GOSOLID_GO_SERVER: `http://127.0.0.1:${goPort}` },
      stdio: "ignore",
    });
    // Go proxies Vite's own paths, so this answers once both are up.
    go = await startBinary(TAILWIND_DEV_BINARY, goPort, "/@vite/client", { GOSOLID_DEV: base });
    // The first page waits on the dev ssr.js build.
    const deadline = Date.now() + 60_000;
    for (;;) {
      const response = await fetch(`${base}/`).catch(() => undefined);
      if (response?.ok === true) break;
      if (Date.now() > deadline) throw new Error(`${base}/ never answered 200`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  });

  test.afterAll(async () => {
    await go?.stop();
    if (vite !== undefined && vite.exitCode === null) {
      const exited = new Promise((resolve) => vite?.once("exit", resolve));
      vite.kill("SIGTERM");
      await exited;
    }
  });

  test("links app.css?direct in the server-rendered head", async ({ request }) => {
    const html = await (await request.get(`${base}/`)).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain('<link rel="stylesheet" href="/src/app.css?direct"');
    const css = await request.get(`${base}/src/app.css?direct`);
    expect(css.status()).toBe(200);
    expect(css.headers()["content-type"]).toMatch(/^text\/css/);
    const body = await css.text();
    expect(body).toContain("tailwindcss v4");
    expect(body).toMatch(/\.rounded-xl\s*\{/);
  });

  test("paints styled before the client runs", async ({ page }) => {
    await page.route("**/*.{js,ts,tsx}*", (route) => route.abort());
    await page.route("**/@vite/client", (route) => route.abort());
    await page.goto(`${base}/`);
    await expectStyled(page);
  });
});
