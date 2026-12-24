// createHydrated() and <ClientOnly> on a cold load of a production build.
// They once shifted the hydration ids after them, which a production page
// doesn't log: its buttons and links just stay dead. The spec builds a copy
// of examples/tailwind that calls them at each level of the tree.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const files: Readonly<Record<string, string>> = {
  "components/counter.tsx": `import { createSignal } from "solid-js";
export function Counter(props: { readonly name: string }) {
  const [count, setCount] = createSignal(0);
  return <button type="button" class={props.name} onClick={() => setCount(count() + 1)}>{count()}</button>;
}
`,
  "components/leaf.tsx": `import { createHydrated } from "@lunarhue/gosolid";
export function Leaf() {
  const hydrated = createHydrated();
  return <p class="leaf" data-ready={String(hydrated())}>leaf</p>;
}
`,
  "routes/layout.tsx": `import { ClientOnly, createHydrated } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
import type { LayoutProps } from "./$types";
export default function RootLayout(props: LayoutProps) {
  const hydrated = createHydrated();
  return (
    <div class="root" data-ready={String(hydrated())}>
      <nav><Link to="/">Home</Link> <Link to="/other">Other</Link></nav>
      <ClientOnly fallback={<i class="root-fallback">waiting</i>}><b class="root-inline">{window.location.host}</b></ClientOnly>
      {props.children}
    </div>
  );
}
`,
  "routes/page.tsx": `import { Counter } from "../components/counter";
export default function HomePage() {
  return <section><h1>Home</h1><Counter name="page-count" /></section>;
}
`,
  "routes/other/page.tsx": `import { ClientOnly, createHydrated } from "@lunarhue/gosolid";
import { Counter } from "../../components/counter";
import { Leaf } from "../../components/leaf";
export default function OtherPage() {
  const hydrated = createHydrated();
  return (
    <section class="page" data-ready={String(hydrated())}>
      <h1>Other</h1>
      <Leaf />
      <ClientOnly><b class="page-inline">{window.location.pathname}</b></ClientOnly>
      <Counter name="page-count" />
    </section>
  );
}
`,
  "routes/nested/layout.tsx": `import { createHydrated } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
import { Counter } from "../../components/counter";
import type { LayoutProps } from "./$types";
export default function NestedLayout(props: LayoutProps) {
  const hydrated = createHydrated();
  return (
    <div class="nested" data-ready={String(hydrated())}>
      <Counter name="layout-count" />
      <Link to="/nested/b">To b</Link>
      {props.children}
    </div>
  );
}
`,
  "routes/nested/a/page.tsx": `import { Counter } from "../../../components/counter";
export default function PageA() {
  return <section><h1>A</h1><Counter name="page-count" /></section>;
}
`,
  "routes/nested/b/page.tsx": `export default function PageB() {
  return <h1>B</h1>;
}
`,
};

/** Clicks a counter the server rendered at 0. */
async function counts(page: Page, name: string): Promise<void> {
  const button = page.locator(`.${name}`);
  await expect(button).toHaveText("0");
  await button.click();
  await expect(button).toHaveText("1");
}

test.describe("createHydrated() and <ClientOnly> in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-hydrated-"));
    for (const file of ["vite.config.ts", "package.json", "src/app.css"]) cpSync(join(EXAMPLE, file), join(app, file));
    for (const file of readdirSync(EXAMPLE).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))) {
      cpSync(join(EXAMPLE, file), join(app, file));
    }
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, "src", file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    const binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
    execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
    server = await startBinary(binary, await freePort(), "/");
  });

  test.afterAll(async () => {
    await server?.stop();
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  /** Loads `path` cold, waits for the client entry, and returns the errors the page throws. */
  const open = async (page: Page, path: string): Promise<Error[]> => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await page.goto(`${server?.url ?? ""}${path}`);
    await hydrated(page);
    await markWindow(page);
    return errors;
  };

  test("in the root layout, the page below hydrates and links navigate in place", async ({ page }) => {
    const errors = await open(page, "/");
    await expect(page.locator(".root")).toHaveAttribute("data-ready", "true");
    await expect(page.locator(".root-inline")).toHaveText(/^127\.0\.0\.1:/);
    await expect(page.locator(".root-fallback")).toHaveCount(0);
    await counts(page, "page-count");
    await page.getByRole("link", { name: "Other" }).click();
    await expect(page.locator("h1")).toHaveText("Other");
    expect(await hasMark(page)).toBe(true);
    // After hydration both start out true.
    await expect(page.locator(".page")).toHaveAttribute("data-ready", "true");
    await expect(page.locator(".page-inline")).toHaveText("/other");
    expect(errors).toEqual([]);
  });

  test("in a nested layout, the layout and its page hydrate", async ({ page }) => {
    const errors = await open(page, "/nested/a");
    await expect(page.locator(".nested")).toHaveAttribute("data-ready", "true");
    await counts(page, "layout-count");
    await counts(page, "page-count");
    await page.getByRole("link", { name: "To b" }).click();
    await expect(page.locator("h1")).toHaveText("B");
    // The layout stayed mounted.
    await expect(page.locator(".layout-count")).toHaveText("1");
    expect(await hasMark(page)).toBe(true);
    expect(errors).toEqual([]);
  });

  test("in a page and a leaf component, both flip and the rest of the page hydrates", async ({ page }) => {
    const errors = await open(page, "/other");
    await expect(page.locator(".page")).toHaveAttribute("data-ready", "true");
    await expect(page.locator(".leaf")).toHaveAttribute("data-ready", "true");
    await expect(page.locator(".page-inline")).toHaveText("/other");
    await counts(page, "page-count");
    expect(errors).toEqual([]);
  });
});
