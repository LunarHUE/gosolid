// Where a page ends up scrolled, in a production build: a `#hash` link to
// another page, reload, and Back to lists that are slow, or that replace a
// page with other margins. The spec builds an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");
/** Longer than the second the scroll manager waits for a page that has loaded. */
const SLOW_MS = 1800;

const list = (rows: string): string => `<ul style={{ margin: 0 }}>
      <For each={${rows}}>{(row) => <li style={{ height: "40px" }}>row {row}</li>}</For>
    </ul>`;

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type none struct{}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("rows.slow", gosolid.NewLoader(func(ctx context.Context, _ none) ([]int, error) {
		select {
		case <-time.After(${SLOW_MS} * time.Millisecond):
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		rows := make([]int, 100)
		for i := range rows {
			rows[i] = i
		}
		return rows, nil
	}))
	app.Handle("rows.fast", gosolid.NewLoader(func(context.Context, none) (int, error) { return 1, nil }))
	// Loads until the test asks for /release.
	held := make(chan struct{})
	release := sync.OnceFunc(func() { close(held) })
	app.Handle("rows.held", gosolid.NewLoader(func(ctx context.Context, _ none) (int, error) {
		select {
		case <-held:
			return 1, nil
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	}))
	mux := http.NewServeMux()
	mux.HandleFunc("/release", func(http.ResponseWriter, *http.Request) { release() })
	mux.HandleFunc("/plain", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<!doctype html><title>Plain</title><h1>Plain</h1><a href='/list'>List</a>"))
	})
	mux.Handle("/", app)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `import { Link } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  return (
    <>
      <nav style={{ position: "fixed", top: 0, right: 0 }}>
        <Link to="/docs" hash="install" id="docs" preload={false}>Docs</Link>
        <Link to="/slow-docs" hash="install" id="slow-docs" preload={false}>Slow docs</Link>
        <Link to="/docs" search={{ p: "/drawer" }} hash="install" id="drawer" preload={false}>Drawer</Link>
        <Link to="/panes" hash="install" id="panes" preload={false}>Panes</Link>
        <Link to="/short" id="short" preload={false}>Short</Link>
        <Link to="/article" id="article" preload={false}>Article</Link>
        <Link to="/long" id="long" preload={false}>Long</Link>
      </nav>
      {props.children}
    </>
  );
}
`,
  "src/routes/page.tsx": `export default () => <h1>Home</h1>;
`,
  "src/routes/list/page.tsx": `import { For } from "solid-js";
const rows = Array.from({ length: 100 }, (_, row) => row);
export default () => (
  <>
    <h1 style={{ margin: 0 }}>List</h1>
    ${list("rows")}
  </>
);
`,
  "src/routes/slow/page.tsx": `import { For, Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { rows: call("rows.slow", {}) } });
export default (props) => (
  <>
    <h1 style={{ margin: 0 }}>Slow</h1>
    <Loading fallback={<p>loading</p>}>
      ${list("props.data.rows.data() ?? []")}
    </Loading>
  </>
);
`,
  "src/routes/short/page.tsx": `export default () => <h1>Short</h1>;
`,
  // Taller than the window, and its margins differ from the list's, so scroll anchoring moves the page when one replaces the other.
  "src/routes/article/page.tsx": `import { For } from "solid-js";
export default () => (
  <>
    <h1>Article</h1>
    <For each={Array.from({ length: 40 }, (_, i) => i)}>{(i) => <p>Paragraph {i}</p>}</For>
  </>
);
`,
  // Tall enough to hold the list's offset itself, with a #install of its own.
  "src/routes/long/page.tsx": `import { For } from "solid-js";
export default () => (
  <>
    <h1>Long</h1>
    <h2 id="install" style={{ "margin-top": "700px" }}>Install elsewhere</h2>
    <For each={Array.from({ length: 200 }, (_, i) => i)}>{(i) => <p>Paragraph {i}</p>}</For>
  </>
);
`,
  "src/routes/docs/page.tsx": `export default () => (
  <>
    <h1>Docs</h1>
    <div style={{ height: "3000px" }} />
    <h2 id="install">Install</h2>
    <div style={{ height: "2000px" }} />
  </>
);
`,
  // The page shows at once, scrolls in an element of its own, and loads until /release.
  "src/routes/panes/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { fast: call("rows.fast", {}), held: call("rows.held", {}) } });
export default (props) => (
  <div id="pane" style={{ height: "600px", overflow: "auto" }}>
    <h1>Panes</h1>
    <p>{props.data.fast.data()}</p>
    <div style={{ height: "1000px" }} />
    <h2 id="install">Install</h2>
    <div style={{ height: "3000px" }} />
    <p id="loaded">{props.data.held.data()}</p>
  </div>
);
`,
  "src/routes/slow-docs/page.tsx": `import { For, Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { rows: call("rows.slow", {}) } });
export default (props) => (
  <>
    <h1>Slow docs</h1>
    <Loading fallback={<p>loading</p>}>
      ${list("props.data.rows.data() ?? []")}
      <h2 id="install">Install</h2>
      <div style={{ height: "2000px" }} />
    </Loading>
  </>
);
`,
};

const scrollY = (page: Page): Promise<number> => page.evaluate(() => Math.round(window.scrollY));

async function scrollTo(page: Page, y: number): Promise<void> {
  await page.evaluate((top) => window.scrollTo(0, top), y);
  await expect.poll(() => scrollY(page)).toBe(y);
}

/** Expects the page to be at `y`, and to stay there once the scroll manager has let go. */
async function settlesAt(page: Page, y: number): Promise<void> {
  await expect.poll(() => scrollY(page)).toBe(y);
  await page.waitForTimeout(300);
  expect(await scrollY(page)).toBe(y);
}

async function installInView(page: Page): Promise<void> {
  const top = (): Promise<number> => page.locator("#install").evaluate((element) => Math.abs(Math.round(element.getBoundingClientRect().top)));
  await expect.poll(top).toBeLessThanOrEqual(1);
  await page.waitForTimeout(300);
  expect(await top()).toBeLessThanOrEqual(1);
}

test.describe("scroll in a production build", () => {
  test.describe.configure({ mode: "serial" });
  test.use({ viewport: { width: 1000, height: 600 } });

  let app = "";
  let server: StartedServer | undefined;
  const url = (path: string): string => `${server?.url ?? ""}${path}`;

  async function open(page: Page, path: string): Promise<void> {
    await page.goto(url(path));
    await hydrated(page);
    await markWindow(page);
  }

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-scroll-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, file);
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

  for (const from of ["/", "/article", "/long"]) {
    test(`a #hash link from ${from} lands on the target of the next page`, async ({ page }) => {
      await open(page, from);
      for (const visit of ["first", "second"]) {
        await page.locator("#docs").click();
        await expect(page.locator("h1"), visit).toHaveText("Docs");
        await installInView(page);
        await page.goBack();
        await expect(page.locator("h1")).not.toHaveText("Docs");
      }
      expect(await hasMark(page)).toBe(true);
    });
  }

  test("a #hash link waits for a target a slow loader renders", async ({ page }) => {
    await open(page, "/long");
    await page.locator("#slow-docs").click();
    // The page still showing has an #install too, and stays at the top.
    await page.waitForTimeout(500);
    await expect(page.locator("h1")).toHaveText("Long");
    expect(await scrollY(page)).toBe(0);
    await expect(page.locator("h1")).toHaveText("Slow docs");
    await installInView(page);
  });

  test("scrolling while a #hash target loads wins over it", async ({ page }) => {
    await open(page, "/article");
    await page.locator("#slow-docs").click();
    await page.mouse.move(300, 300);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => scrollY(page)).toBeGreaterThan(0);
    await expect(page.locator("#install")).toBeAttached();
    await page.waitForTimeout(300);
    expect(await scrollY(page)).toBeLessThan(1000);
  });

  for (const priority of ["", " !important"]) {
    test(`a #hash link lands on its target with smooth scrolling${priority}, from down the page`, async ({ page }) => {
      await open(page, "/article");
      await scrollTo(page, 500);
      await page.addStyleTag({ content: `html { scroll-behavior: smooth${priority} }` });
      await page.locator("#docs").click();
      await expect(page.locator("h1")).toHaveText("Docs");
      await installInView(page);
    });
  }

  test("a push that keeps the page and its #hash never jumps to the top", async ({ page }) => {
    await open(page, "/docs#install");
    await installInView(page);
    await page.evaluate(() => {
      const seen: number[] = [];
      Object.assign(window, { seen });
      window.addEventListener("scroll", () => seen.push(window.scrollY));
    });
    await page.locator("#drawer").click();
    await expect(page).toHaveURL(/p=/);
    await installInView(page);
    const seen: unknown = await page.evaluate("Math.min(window.scrollY, ...window.seen)");
    expect(seen).toBeGreaterThan(1000);
  });

  test("the user can scroll an element that holds the #hash target while the page still loads", async ({ page }) => {
    await open(page, "/");
    await page.locator("#panes").click();
    await expect(page.locator("h1")).toHaveText("Panes");
    await installInView(page);
    const top = (): Promise<number> => page.locator("#pane").evaluate((element) => element.scrollTop);
    const before = await top();
    await page.mouse.move(300, 300);
    await page.mouse.wheel(0, 400);
    await expect.poll(top).toBe(before + 400);
    await expect(page.locator("#loaded")).toBeEmpty();
    await page.request.get(url("/release"));
    await expect(page.locator("#loaded")).toHaveText("1");
    await page.waitForTimeout(300);
    expect(await top()).toBe(before + 400);
  });

  for (const [name, script] of [
    ["location.replace()", "location.replace('/article')"],
    ["a plain link to the same URL", "document.body.append(Object.assign(document.createElement('a'), { href: '/list', id: 'same' })); document.querySelector('#same').click()"],
  ] as const) {
    test(`${name} starts at the top, though it keeps the history entry`, async ({ page }) => {
      await open(page, "/list");
      await scrollTo(page, 600);
      const loaded = page.waitForEvent("load");
      await page.evaluate(script);
      await loaded;
      await hydrated(page);
      expect(await hasMark(page)).toBe(false);
      await settlesAt(page, 0);
      // Nor does a reload bring the old position back.
      await page.reload();
      await hydrated(page);
      await settlesAt(page, 0);
    });
  }

  for (const path of ["/list", "/slow"]) {
    for (const [id, title] of [["short", "Short"], ["article", "Article"], ["long", "Long"]] as const) {
      test(`Back from ${title} restores ${path}`, async ({ page }) => {
        // Before the app loads, since its cache keeps the Date.now it starts with.
        await page.clock.install();
        await open(page, path);
        await expect(page.locator("li")).toHaveCount(100);
        await scrollTo(page, 3000);
        await page.locator(`#${id}`).click();
        await expect(page.locator("h1")).toHaveText(title);
        await expect.poll(() => scrollY(page)).toBe(0);
        // Past the data cache's ten seconds, so /slow loads again.
        await page.clock.fastForward(60_000);
        const reloaded = path === "/slow" ? page.waitForRequest(/\/_data/) : undefined;
        await page.goBack();
        await reloaded;
        await expect(page.locator("li")).toHaveCount(100);
        await settlesAt(page, 3000);
        expect(await hasMark(page)).toBe(true);
      });
    }
  }

  test("scrolling while a slow list loads wins over the restore", async ({ page }) => {
    await page.clock.install();
    await open(page, "/slow");
    await expect(page.locator("li")).toHaveCount(100);
    await scrollTo(page, 3000);
    await page.locator("#article").click();
    await expect(page.locator("h1")).toHaveText("Article");
    await page.clock.fastForward(60_000);
    const loading = page.waitForRequest(/\/_data/);
    await page.goBack();
    await loading;
    await expect.poll(() => scrollY(page)).toBeGreaterThan(500);
    await page.mouse.move(300, 300);
    await page.mouse.wheel(0, -200);
    await expect(page.locator("li")).toHaveCount(100);
    await page.waitForTimeout(500);
    expect(await scrollY(page)).toBeLessThan(1000);
  });

  for (const path of ["/list", "/slow"]) {
    test(`reload keeps the position on ${path}`, async ({ page }) => {
      await open(page, path);
      await expect(page.locator("li")).toHaveCount(100);
      await scrollTo(page, 600);
      await page.reload();
      await hydrated(page);
      await expect(page.locator("li")).toHaveCount(100);
      await settlesAt(page, 600);
      // A second reload starts from what the first one restored.
      await page.reload();
      await hydrated(page);
      await expect(page.locator("li")).toHaveCount(100);
      await settlesAt(page, 600);
    });
  }

  test("Back after a reload restores the entry of the earlier page load", async ({ page }) => {
    await open(page, "/list");
    await scrollTo(page, 600);
    await page.locator("#article").click();
    await expect(page.locator("h1")).toHaveText("Article");
    await scrollTo(page, 300);
    await page.reload();
    await hydrated(page);
    await settlesAt(page, 300);
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("List");
    await settlesAt(page, 600);
    await page.goForward();
    await expect(page.locator("h1")).toHaveText("Article");
    await settlesAt(page, 300);
  });

  test("Back from another document restores the list, and a new visit starts at the top", async ({ page }) => {
    await open(page, "/list");
    await scrollTo(page, 600);
    await page.goto(url("/plain"));
    await page.goBack();
    await hydrated(page);
    await settlesAt(page, 600);

    await page.goto(url("/plain"));
    await page.getByRole("link", { name: "List" }).click();
    await hydrated(page);
    await settlesAt(page, 0);
    await page.goBack();
    await page.goBack();
    await hydrated(page);
    await settlesAt(page, 600);
  });
});
