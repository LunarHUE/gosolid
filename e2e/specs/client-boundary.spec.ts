// A default import of a *.client.tsx component becomes a clientOnly()
// boundary. The production tests read examples/tailwind's binary, whose
// LocalTime imports local-time.client.tsx. The dev tests run Vite on a copy
// of that example with pages of their own, so they can edit its files.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, TAILWIND_BINARY, TAILWIND_DEV_BINARY, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

/** Collects what the page logs as a warning or an error, such as a hydration mismatch. */
function problems(page: Page): string[] {
  const found: string[] = [];
  page.on("pageerror", (error) => found.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") found.push(message.text());
  });
  return found;
}

/** A promise to hold a request on, and the function that lets it go. */
function gate(): { readonly held: Promise<void>; readonly release: () => void } {
  let open: (() => void) | undefined;
  const held = new Promise<void>((resolve) => (open = resolve));
  return { held, release: () => open?.() };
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
  const chunk = "**/local-time.client-*.js";

  test("keeps the component out of ssr.js and in a chunk of its own", () => {
    const assets = join(EXAMPLE, "dist", "client", "assets");
    // Only local-time.client.tsx formats with dateStyle.
    const chunks = readdirSync(assets).filter((file) => file.endsWith(".js") && readFileSync(join(assets, file), "utf8").includes("dateStyle"));
    expect(chunks).toEqual([expect.stringMatching(/^local-time\.client-/)]);
    expect(readFileSync(join(EXAMPLE, "dist", "ssr.js"), "utf8")).not.toContain("dateStyle");
  });

  test("hydrates the server's fallback, then loads the chunk once and swaps the component in", async ({ page }) => {
    const found = problems(page);
    const { held, release } = gate();
    let requests = 0;
    await page.route(chunk, async (route) => {
      requests += 1;
      await held;
      await route.continue();
    });
    await page.goto(url("/items/atlas"));
    const time = page.locator("main header time");
    await expect(time).toHaveText("2026-11-28");
    const fallback = await time.elementHandle();
    await hydrated(page);
    await expect.poll(() => requests).toBe(1);
    // Hydration kept the element the server sent.
    expect(await fallback?.evaluate((element) => element.isConnected)).toBe(true);
    release();
    await expect(page.locator("main header .local-time")).toHaveAttribute("datetime", "2026-11-28T09:14:00Z");
    expect(await fallback?.evaluate((element) => element.isConnected)).toBe(false);
    expect(requests).toBe(1);
    expect(found).toEqual([]);
  });

  test("shows the error view when the chunk fails to load", async ({ page }) => {
    await page.route(chunk, (route) => route.abort());
    await page.goto(url("/items/atlas"));
    await expect(page.locator(".error-view")).toBeVisible();
    await expect(page.locator(".workspace-name")).toHaveText("Acme Platform");
  });
});

const widget = (word: string): string => `// Reads the DOM as it loads, so it would throw in QuickJS.
const tag = document.documentElement.tagName;
import Inner from "./inner.client";
export interface WidgetProps { readonly label: string }
void Inner.preload();
export default function Widget(props: WidgetProps) {
  return (
    <>
      <button type="button" class="widget">{${JSON.stringify(word)}} {props.label} {tag}</button>
      <Inner text="inner" fallback={<i class="inner-fallback">never</i>} />
    </>
  );
}
`;
// Spreads its props onto an element, so a fallback that reached it would show.
const inner = `export default function Inner(props: { readonly text: string }) {
  return <p class="inner" {...props}>{props.text}</p>;
}
`;
// A client entry of the app's own, which imports a component too.
const clientEntry = `import { hydrateApp } from "@lunarhue/gosolid/client";
import { render } from "@solidjs/web";
import { routes } from "virtual:gosolid/routes";
import Inner from "./components/inner.client";
await hydrateApp({ routes, hot: import.meta.hot });
await Inner.preload();
const box = document.createElement("div");
box.id = "from-entry";
document.body.append(box);
render(() => <Inner text="entry" fallback="never" />, box);
`;
const boundaryPage = `import Widget, { type WidgetProps } from "../../components/widget.client";
export default function BoundaryPage() {
  const props: WidgetProps = { label: "one" };
  return (
    <section>
      <input class="draft" onPointerEnter={() => void Widget.preload()} />
      <Widget {...props} fallback={<span class="widget-fallback">waiting</span>} />
    </section>
  );
}
`;
// createHydrated() and an inline <ClientOnly>, each with server markup after it.
const hydratedPage = `import { ClientOnly, createHydrated } from "@lunarhue/gosolid";
import { createSignal } from "solid-js";
export default function HydratedPage() {
  const hydrated = createHydrated();
  const [count, setCount] = createSignal(0);
  return (
    <section class="hydrated-page" data-ready={String(hydrated())}>
      <ClientOnly fallback={<i class="inline-fallback">waiting</i>}><b class="inline">{window.location.pathname}</b></ClientOnly>
      <button type="button" class="count" onClick={() => setCount(count() + 1)}>{count()}</button>
    </section>
  );
}
`;

// The dev app also has a Solid lazy() component, which the server does render.
const lazyPanel = `import { createSignal } from "solid-js";
import "./lazy-panel.css";
export default function LazyPanel() {
  const [count, setCount] = createSignal(0);
  return <button type="button" class="lazy-panel" onClick={() => setCount((n) => n + 1)}>count {count()}</button>;
}
`;
const lazyPage = `import { lazy, Loading } from "solid-js";
const LazyPanel = lazy(() => import("../../components/lazy-panel"));
export default function LazyPage() {
  return <Loading fallback={<p>waiting</p>}><LazyPanel /></Loading>;
}
`;

test.describe("vite dev server", () => {
  test.describe.configure({ mode: "serial" });

  let app = "";
  let vite: ChildProcess | undefined;
  let go: StartedServer | undefined;
  let base = "";

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    // Inside the example, so packages resolve from its node_modules.
    app = mkdtempSync(join(EXAMPLE, ".e2e-boundary-"));
    for (const file of ["src", "vite.config.ts", "package.json"]) cpSync(join(EXAMPLE, file), join(app, file), { recursive: true });
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    mkdirSync(join(app, "src/routes/boundary"));
    writeFileSync(join(app, "src/routes/boundary/page.tsx"), boundaryPage);
    mkdirSync(join(app, "src/routes/hydrated"));
    writeFileSync(join(app, "src/routes/hydrated/page.tsx"), hydratedPage);
    writeFileSync(join(app, "src/components/widget.client.tsx"), widget("first"));
    writeFileSync(join(app, "src/components/inner.client.tsx"), inner);
    writeFileSync(join(app, "src/entry-client.tsx"), clientEntry);
    mkdirSync(join(app, "src/routes/lazy"));
    writeFileSync(join(app, "src/routes/lazy/page.tsx"), lazyPage);
    writeFileSync(join(app, "src/components/lazy-panel.tsx"), lazyPanel);
    writeFileSync(join(app, "src/components/lazy-panel.css"), ".lazy-panel { font-variant-numeric: tabular-nums; }\n");

    const [vitePort, goPort] = await Promise.all([freePort(), freePort()]);
    base = `http://127.0.0.1:${vitePort}`;
    vite = spawn(join(EXAMPLE, "node_modules", ".bin", "vite"), ["--port", String(vitePort), "--strictPort", "--host", "127.0.0.1"], {
      cwd: app,
      env: { ...process.env, GOSOLID_GO_SERVER: `http://127.0.0.1:${goPort}` },
      stdio: "ignore",
    });
    go = await startBinary(TAILWIND_DEV_BINARY, goPort, "/@vite/client", { GOSOLID_DEV: base });
    // Polls the text, so a failure shows the server's error page.
    await expect
      .poll(async () => (await fetch(`${base}/boundary`).catch(() => undefined))?.text(), { timeout: 60_000 })
      .toContain("widget-fallback");
  });

  test.afterAll(async () => {
    await go?.stop();
    if (vite !== undefined && vite.exitCode === null) {
      const exited = new Promise((resolve) => vite?.once("exit", resolve));
      vite.kill("SIGTERM");
      await exited;
    }
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  test("renders the fallback on the server and leaves the component out of ssr.js", async ({ request }) => {
    expect(await (await request.get(`${base}/boundary`)).text()).toMatch(/<span[^>]*class="?widget-fallback"?[^>]*>waiting<\/span>/);
    const ssr = await request.get(`${base}/__gosolid/ssr.js`);
    expect(ssr.status()).toBe(200);
    expect(await ssr.text()).not.toContain("documentElement.tagName");
  });

  test("keeps focus and typed input around the boundary while the component swaps in", async ({ page }) => {
    const found = problems(page);
    const { held, release } = gate();
    await page.route("**/widget.client.tsx*", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`${base}/boundary`);
    const input = page.locator(".draft");
    const before = await input.elementHandle();
    await hydrated(page);
    await input.focus();
    await page.keyboard.type("draft");
    await expect(page.locator(".widget-fallback")).toHaveText("waiting");
    release();
    await expect(page.locator(".widget")).toHaveText("first one HTML");
    await expect(page.locator(".widget-fallback")).toHaveCount(0);
    await expect(input).toHaveValue("draft");
    await expect(input).toBeFocused();
    expect(await before?.evaluate((element) => element.isConnected)).toBe(true);
    expect(found).toEqual([]);
  });

  test("renders components at once in a *.client module and the client entry", async ({ page }) => {
    const found = problems(page);
    await page.goto(`${base}/boundary`);
    await expect(page.locator("section .inner")).toHaveText("inner");
    await expect(page.locator("#from-entry .inner")).toHaveText("entry");
    await expect(page.locator(".inner-fallback")).toHaveCount(0);
    await expect(page.locator(".inner[fallback]")).toHaveCount(0);
    expect(found).toEqual([]);
  });

  test("hydrates a page with createHydrated() and <ClientOnly> without a key miss", async ({ page }) => {
    const found = problems(page);
    await page.goto(`${base}/hydrated`);
    await expect(page.locator(".hydrated-page")).toHaveAttribute("data-ready", "true");
    await expect(page.locator(".inline")).toHaveText("/hydrated");
    await expect(page.locator(".inline-fallback")).toHaveCount(0);
    await page.locator(".count").click();
    await expect(page.locator(".count")).toHaveText("1");
    expect(found).toEqual([]);
  });

  test("hot-updates the component without reloading the page", async ({ page }) => {
    await page.goto(`${base}/boundary`);
    await expect(page.locator(".widget")).toHaveText("first one HTML");
    await markWindow(page);
    await page.locator(".draft").fill("kept");
    writeFileSync(join(app, "src/components/widget.client.tsx"), widget("second"));
    await expect(page.locator(".widget")).toHaveText("second one HTML");
    // So does a component that one imports.
    writeFileSync(join(app, "src/components/inner.client.tsx"), inner.replace("{props.text}", "{props.text} edited"));
    await expect(page.locator("section .inner")).toHaveText("inner edited");
    expect(await hasMark(page)).toBe(true);
    await expect(page.locator(".draft")).toHaveValue("kept");
  });

  test("renders a lazy() component on cold and repeat loads, and hydrates it", async ({ page, request }) => {
    const found = problems(page);
    const panel = page.locator(".lazy-panel");
    // The first load has Go fetch a bundle for this route. The rest are warm.
    for (let load = 0; load < 3; load++) {
      const response = await request.get(`${base}/lazy`);
      const html = await response.text();
      expect(response.status(), html).toBe(200);
      expect(html).toMatch(/<button[^>]*class="?lazy-panel/);
      expect(html.match(/<link rel="modulepreload" href="\/src\/components\/lazy-panel\.tsx"/g)).toHaveLength(1);
      expect(html.match(/<link rel="stylesheet" href="\/src\/components\/lazy-panel\.css\?direct"/g)).toHaveLength(1);
    }
    for (let load = 0; load < 2; load++) {
      await page.goto(`${base}/lazy`);
      await expect(panel).toHaveText("count 0");
      await expect(panel).toHaveCSS("font-variant-numeric", "tabular-nums");
      await expect(page.locator("#from-entry .inner")).toBeVisible();
      await panel.click();
      await expect(panel).toHaveText("count 1");
    }
    // An edit makes a new bundle and a new copy of the module in the browser.
    writeFileSync(join(app, "src/components/lazy-panel.tsx"), lazyPanel.replace("count {", "edited {"));
    await expect(panel).toHaveText(/^edited/);
    await page.reload();
    await expect(panel).toHaveText("edited 0");
    await expect(page.locator("#from-entry .inner")).toBeVisible();
    await panel.click();
    await expect(panel).toHaveText("edited 1");
    expect(found).toEqual([]);
  });
});
