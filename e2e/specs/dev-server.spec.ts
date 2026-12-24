// The Vite dev server on apps written for each case, loaded cold: what Go
// renders from the dev ssr.js has to hydrate in the browser.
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
