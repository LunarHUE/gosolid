// The Vite dev server on apps written for each case, loaded cold: what Go
// renders from the dev ssr.js has to hydrate in the browser.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startDevApp, type DevApp } from "../dev-app.ts";

// In order, in one worker, so each group starts its app once.
test.describe.configure({ mode: "default" });

/** Collects what goes wrong in `page`: uncaught errors, console warnings and errors, and its document loads. */
function watch(page: Page): { readonly problems: string[]; readonly documents: string[] } {
  const seen = { problems: [] as string[], documents: [] as string[] };
  page.on("pageerror", (error) => seen.problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "warning" || message.type() === "error") seen.problems.push(message.text());
  });
  page.on("request", (request) => {
    if (request.isNavigationRequest()) seen.documents.push(request.url());
  });
  return seen;
}

/** Keeps open-in-editor requests from Vite, so no editor starts, and lists the files they name. */
async function interceptEditor(page: Page): Promise<(string | null)[]> {
  const files: (string | null)[] = [];
  await page.route(
    (url) => url.pathname.endsWith("/__open-in-editor"),
    async (route) => {
      files.push(new URL(route.request().url()).searchParams.get("file"));
      await route.fulfill({ status: 200, body: "" });
    },
  );
  return files;
}

const counter = (body: string): string => `import { createSignal, For, Show } from "solid-js";
export default function Page() {
  const [n, setN] = createSignal(0);
  const Button = () => <button onClick={() => setN(n() + 1)}>clicks {n()}</button>;
  return <section>${body}</section>;
}
`;

test.describe("<Show> in a server-rendered page", () => {
  let app: DevApp | undefined;

  const pages = {
    when: `<Show when={true}><button onClick={() => setN(n() + 1)}>clicks {n()}</button></Show>`,
    fallback: `<Show when={false} fallback={<button onClick={() => setN(n() + 1)}>clicks {n()}</button>}>no</Show>`,
    function: `<Show when={"x"}>{(x) => <button title={x()} onClick={() => setN(n() + 1)}>clicks {n()}</button>}</Show>`,
    sibling: `<Show when={true}><p>shown</p></Show><For each={[1]}>{() => <Button />}</For>`,
  };

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    app = await startDevApp(Object.fromEntries(Object.entries(pages).map(([name, body]) => [`src/routes/${name}/page.tsx`, counter(body)])));
  });

  test.afterAll(async () => {
    await app?.stop();
  });

  for (const name of Object.keys(pages)) {
    test(`hydrates: ${name}`, async ({ page }) => {
      test.setTimeout(60_000);
      const seen = watch(page);
      await page.goto(`${app?.vite ?? ""}/${name}`);
      await page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });
      await page.getByRole("button").click();
      await expect(page.getByRole("button")).toHaveText("clicks 1");
      expect(seen.problems).toEqual([]);
    });
  }
});

test.describe("a cold dependency cache", () => {
  let app: DevApp | undefined;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    app = await startDevApp({
      // What only Document imports never reaches the browser, so the scan has to get past it.
      "src/head.server.ts": `export const generator = "gosolid";\n`,
      "src/routes/layout.tsx": `import type { JSX } from "@solidjs/web";
import { Head, Link, type DocumentProps } from "@lunarhue/gosolid/router";
import { generator } from "../head.server";
export function Document(props: DocumentProps) {
  return <html lang="en"><head><meta name="generator" content={generator} /><Head /></head><body>{props.children}</body></html>;
}
export default (props: { children: JSX.Element }) => <><nav><Link to="/other">other</Link></nav>{props.children}</>;
`,
      "src/routes/page.tsx": counter("<Button /><Show when={n() > 9}>many</Show><For each={[1]}>{() => <i>row</i>}</For>"),
      "src/routes/other/page.tsx": "export default () => <h1>Other</h1>;\n",
    });
  });

  test.afterAll(async () => {
    await app?.stop();
  });

  test("loads the first page once, even behind a slow loader", async ({ page }) => {
    test.setTimeout(60_000);
    const seen = watch(page);
    // Gives a reload time to overlap the first page's hydration.
    await page.route(
      (url) => url.pathname === "/",
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 300));
        await route.continue();
      },
    );
    await page.goto(`${app?.vite ?? ""}/`);
    await page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });
    await page.getByRole("button").click();
    await expect(page.getByRole("button")).toHaveText("clicks 1");
    await page.getByRole("link", { name: "other" }).click();
    await expect(page.getByRole("heading", { name: "Other" })).toBeVisible();
    // Vite waits a moment before it bundles again and reloads.
    await page.waitForTimeout(1_000);
    expect(seen.documents).toEqual([`${app?.vite ?? ""}/`]);
    expect(seen.problems).toEqual([]);
    expect(app?.output()).not.toMatch(/optimized dependencies changed|new dependencies optimized|Failed to run dependency scan|Failed to resolve dependency/);
  });
});

test.describe("client modules outside src/", () => {
  let app: DevApp | undefined;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    // The layout create-gosolid --no-src writes, plus files at the root.
    app = await startDevApp(
      {
        "routes/layout.tsx": `import type { JSX } from "@solidjs/web";\nimport "../styles/app.css";\nexport default (props: { children: JSX.Element }) => <main>{props.children}</main>;\n`,
        "routes/page.tsx": `import { createSignal } from "solid-js";
import items from "../data/items.json";
import { label } from "../lib/helper";
export default function Page() {
  const [n, setN] = createSignal(0);
  return <section><ul>{items.join(" ")}</ul><button onClick={() => setN(n() + 1)}>{label(n())}</button></section>;
}
`,
        "data/items.json": `["one", "two"]\n`,
        "images/dot.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><desc>${"x".repeat(5000)}</desc></svg>\n`,
        "lib/helper.ts": "export const label = (n: number): string => `clicks ${n}`;\n",
        "styles/app.css": `main { color: rgb(1, 2, 3); background: url("../images/dot.svg"); }\n`,
      },
      { gosolid: `{ routesDir: "routes" }` },
    );
  });

  test.afterAll(async () => {
    await app?.stop();
  });

  for (const front of ["vite", "go"] as const) {
    test(`loads them from the ${front} port`, async ({ page }) => {
      test.setTimeout(60_000);
      const seen = watch(page);
      const missing: string[] = [];
      // A url() in a stylesheet, which no module imports.
      const dot = page.waitForResponse((response) => new URL(response.url()).pathname === "/images/dot.svg");
      page.on("response", (response) => {
        if (response.status() >= 400) missing.push(`${response.status()} ${response.url()}`);
      });
      await page.goto(`${app?.[front] ?? ""}/`);
      await page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });
      await page.getByRole("button").click();
      await expect(page.getByRole("button")).toHaveText("clicks 1");
      await expect(page.locator("ul")).toHaveText("one two");
      await expect(page.locator("main")).toHaveCSS("color", "rgb(1, 2, 3)");
      expect((await dot).headers()["content-type"]).toBe("image/svg+xml");
      expect(missing.filter((line) => !line.endsWith("/favicon.ico"))).toEqual([]);
      expect(seen.problems.filter((line) => !line.includes("404"))).toEqual([]);
    });
  }
});

test.describe("files in the error overlay", () => {
  let app: DevApp | undefined;

  test.beforeAll(async () => {
    test.setTimeout(90_000);
    app = await startDevApp({
      "src/util/explode.ts": `export function explode(): never {\n  throw new Error("boom");\n}\n`,
      "src/routes/(site)/boom/page.tsx": `import { explode } from "../../../util/explode";\nexport default function Boom() {\n  return <p>{explode()}</p>;\n}\n`,
      "src/util/label.ts": `export const label = "fine";\n`,
      "src/routes/ok/page.tsx": `import { label } from "../../util/label";\nexport default () => <p>{label}</p>;\n`,
    });
  });

  test.afterAll(async () => {
    await app?.stop();
  });

  for (const front of ["vite", "go"] as const) {
    test(`a failed server render's frames open by absolute path, from the ${front} port`, async ({ page }) => {
      test.setTimeout(60_000);
      const files = await interceptEditor(page);
      const response = await page.goto(`${app?.[front] ?? ""}/boom`);
      expect(response?.status()).toBe(500);

      const helper = "src/util/explode.ts:2:13";
      const route = "src/routes/(site)/boom/page.tsx:3:14";
      const links = page.locator("vite-error-overlay .stack a.file-link");
      const paths = [`${app?.dir ?? ""}/${helper}`, `${app?.dir ?? ""}/${route}`];
      await links.filter({ hasText: helper }).click({ timeout: 10_000 });
      await links.filter({ hasText: route }).first().click({ timeout: 10_000 });
      await expect.poll(() => files).toEqual(paths);

      // The page under the overlay and Go's log keep paths from the app root.
      const shown = page.locator("main pre.stack");
      await expect(shown).toContainText(`(${helper})`);
      await expect(shown).toContainText(`(${route})`);
      await expect(shown).not.toContainText(app?.dir ?? "");
      expect(app?.goOutput()).toContain(`(${helper})`);
      expect(app?.goOutput()).not.toContain(`${app?.dir ?? ""}/src`);
    });
  }

  test("a compile error's file still opens by absolute path", async ({ page }) => {
    test.setTimeout(60_000);
    const files = await interceptEditor(page);
    await page.goto(`${app?.vite ?? ""}/ok`);
    await page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });
    const file = join(app?.dir ?? "", "src/util/label.ts");
    writeFileSync(file, `import "./gone";\nexport const label = "fine";\n`);
    const link = page.locator("vite-error-overlay .file a.file-link");
    await link.click({ timeout: 10_000 });
    await expect.poll(() => files).toEqual([`${file}:1:7`]);
  });
});
