// A deploy that replaces a lazy route's chunk while a page of the old build is
// open. The spec builds one small app three times and swaps the binaries on a port.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const files = (build: string): Readonly<Record<string, string>> => ({
  "main.go": `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"strings"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type input struct {
	Filter string \`json:"filter"\`
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("item.get", gosolid.NewLoader(func(_ context.Context, in input) (string, error) {
		return "filter=" + in.Filter, nil
	}))
	log.Fatal(http.ListenAndServe(*addr, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Page loads of an item go elsewhere while the cookie is there, as with an expired session.
		if _, err := r.Cookie("away"); err == nil && strings.HasPrefix(r.URL.Path, "/items/") {
			http.Redirect(w, r, "/about", http.StatusFound)
			return
		}
		app.ServeHTTP(w, r)
	})))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `import { Link, useNavigate, useRevalidator } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  const navigate = useNavigate();
  const { revalidate } = useRevalidator();
  return (
    <>
      <nav style="position: fixed; top: 0">
        <Link to="/" id="home" preload={false}>Home</Link>
        <Link to="/about" id="about" preload={false}>About</Link>
        <Link to="/items/[id]" id="item" preload={false} params={{ id: "1" }} search={{ view: "compact", filter: "open" }} hash="details">Item</Link>
        <Link to="/items/[id]" id="other" preload={false} params={{ id: "1" }} search={{ view: "full", filter: "done" }}>Other</Link>
        <Link to="/draft" id="draft" preload={false}>Draft</Link>
        <button id="revalidate" onClick={() => void revalidate()}>Revalidate</button>
        <button id="stateful" onClick={() => void navigate("/items/[id]", { params: { id: "1" }, search: { view: "compact", filter: "open" }, hash: "details", state: { from: "list" } })}>Stateful</button>
        <button id="noted" onClick={() => void navigate("/draft", { search: { n: "1" }, hash: "notes", state: { from: "list" } })}>Noted</button>
      </nav>
      <main>{props.children}</main>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default () => <h1>Home page</h1>;\n`,
  "src/routes/about/page.tsx": `export default () => <h1>About page</h1>;\n`,
  // The query param \`view\` is the page's own; the loader reads only \`filter\`.
  "src/routes/items/[id]/page.tsx": `import { call, defineRoute, query } from "@lunarhue/gosolid";
import * as v from "valibot";
export const route = defineRoute({ search: v.object({ view: v.string() }), data: { item: call("item.get", { filter: query("filter") }) } });
export default function ItemPage(props) {
  return <><h1>Item ${build}</h1><div style="height: 3000px" /><p id="details">{props.data.item.data()} view={props.search().view}</p><div style="height: 3000px" /></>;
}
`,
  // Asks in the page before it is left, but not before a page load.
  "src/routes/draft/page.tsx": `import { useBeforeLeave } from "@lunarhue/gosolid/router";
import { createSignal, Show } from "solid-js";
export default function DraftPage() {
  const [prompt, setPrompt] = createSignal();
  useBeforeLeave(async (event) => {
    if (!(await new Promise((resolve) => setPrompt(() => resolve)))) event.preventDefault();
    setPrompt(undefined);
  }, { when: () => false });
  return <><h1>Draft ${build}</h1><Show when={prompt()}><button id="stay" onClick={() => prompt()(false)}>Stay</button><button id="leave" onClick={() => prompt()(true)}>Leave</button></Show></>;
}
`,
  // Go gives the second view no context, so each page load asks /_data for it.
  "src/routes/beside/page.tsx": `import { createMemoryHistory, RouterView } from "@lunarhue/gosolid/router";
export default () => <><h1>Beside page</h1><RouterView name="side" history={createMemoryHistory(["/about"])} fallback={<p>waiting</p>} /></>;
`,
});

const target = "/items/1?view=compact&filter=open#details";
const noted = "/draft?n=1#notes";
const isChunk = (url: URL): boolean => /\/_client\/.*\.js$/.test(url.pathname);
const isData = (url: URL): boolean => url.pathname === "/_data";

interface Watched {
  /** The page loads since, by path, query and hash as the browser sent them. */
  readonly documents: string[];
  readonly errors: string[];
}

function watch(page: Page): Watched {
  const seen: Watched = { documents: [], errors: [] };
  page.on("pageerror", (error) => seen.errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.resourceType() === "document") seen.documents.push(url.pathname + url.search);
  });
  return seen;
}

const binary = (app: string): string => join(app, "bin", process.platform === "win32" ? "server.exe" : "server");

/** Answers requests that match `only` after `ms`. */
async function delay(page: Page, only: (url: URL) => boolean, ms: number): Promise<void> {
  await page.route(only, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    // The page may have moved on and dropped the request.
    await route.continue().catch(() => undefined);
  });
}

const historyState = (page: Page): Promise<unknown> => page.evaluate((): unknown => window.history.state);

/** Answers /_data as a newer build would, while the page loads stay on the old one. */
async function staleData(page: Page): Promise<void> {
  await page.route(isData, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, headers: { ...response.headers(), "x-build-id": "newer" } });
  });
}

test.skip(process.env["E2E_BASE_URL"] !== undefined, "Starts its own servers, so it needs a local toolchain.");

test.describe("a deploy that replaces a route's chunk", () => {
  // In order, since they share a port, and each runs when one before it fails.
  test.describe.configure({ mode: "default" });

  const apps: string[] = [];
  let server: StartedServer | undefined;
  let port = 0;

  function build(name: string): string {
    // Inside the example, so packages and the Go module resolve from it.
    const app = mkdtempSync(join(EXAMPLE, ".e2e-skew-deploy-"));
    apps.push(app);
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files(name))) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    execFileSync("go", ["build", "-o", binary(app), `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
    return app;
  }

  async function serve(app: string | undefined): Promise<void> {
    await server?.stop();
    server = undefined;
    server = await startBinary(binary(app ?? ""), port, "/");
  }

  /** Opens `path` on build A, hydrated and marked. */
  async function open(page: Page, path = "/"): Promise<Watched> {
    await serve(apps[0]);
    await page.goto(`${server?.url}${path}`);
    await hydrated(page);
    await markWindow(page);
    return watch(page);
  }

  test.beforeAll(async () => {
    test.setTimeout(360_000);
    port = await freePort();
    build("A");
    build("B");
    build("C");
  });

  test.afterAll(async () => {
    await server?.stop();
    for (const app of apps) rmSync(app, { recursive: true, force: true });
  });

  async function onItem(page: Page, name: string): Promise<void> {
    await expect(page.locator("h1")).toHaveText(`Item ${name}`);
    await expect(page.locator("#details")).toHaveText("filter=open view=compact");
    expect(page.url()).toBe(`${server?.url}${target}`);
    // At the hash, too.
    await expect(page.locator("#details")).toBeInViewport();
  }

  async function onBuildB(page: Page, seen: Watched): Promise<void> {
    await onItem(page, "B");
    expect(await hasMark(page)).toBe(false);
    expect(seen.documents).toEqual(["/items/1?view=compact&filter=open"]);
    expect(seen.errors).toEqual([]);
  }

  /** Opens a page whose second view asks for data at once, behind a cache that keeps serving the old build's HTML. */
  async function openStale(page: Page): Promise<Watched> {
    await serve(apps[0]);
    const seen = watch(page);
    await staleData(page);
    await page.goto(`${server?.url}/beside#here`);
    return seen;
  }

  test("the chunk's 404 beats the /_data headers", async ({ page }) => {
    const seen = await open(page);
    await serve(apps[1]);
    await delay(page, isData, 400);
    await page.locator("#item").click();
    await onBuildB(page, seen);
  });

  test("the /_data headers beat the chunk's 404", async ({ page }) => {
    const seen = await open(page);
    await serve(apps[1]);
    await delay(page, isChunk, 400);
    await page.locator("#item").click();
    await onBuildB(page, seen);
  });

  test("the chunk was loaded before the deploy", async ({ page }) => {
    const seen = await open(page);
    // Another query, so the click after the deploy asks for data of its own.
    await page.locator("#other").click();
    await expect(page.locator("h1")).toHaveText("Item A");
    await page.locator("#home").click();
    await expect(page.locator("h1")).toHaveText("Home page");
    await serve(apps[1]);
    await page.locator("#item").click();
    await onBuildB(page, seen);
  });

  test("the old server answers /_data and the new one the chunk", async ({ page }) => {
    const seen = await open(page);
    const url = server?.url ?? "";
    const old = await page.request.get(`${url}/_data?path=${encodeURIComponent("/items/1?view=compact&filter=open")}`);
    const answer = { status: 200, headers: old.headers(), body: await old.body() };
    await serve(apps[1]);
    await delay(page, isChunk, 300);
    await page.route(isData, (route) => route.fulfill(answer), { times: 1 });
    await page.locator("#item").click();
    await onBuildB(page, seen);
  });

  test("a click elsewhere before the chunk fails wins", async ({ page }) => {
    const seen = await open(page);
    await serve(apps[1]);
    await delay(page, isData, 400);
    const missing = page.waitForResponse((response) => isChunk(new URL(response.url())) && response.status() === 404);
    await page.locator("#item").click();
    await missing;
    await page.locator("#about").click();
    await expect.poll(() => hasMark(page).catch(() => true)).toBe(false);
    await expect(page.locator("h1")).toHaveText("About page");
    expect(new URL(page.url()).pathname).toBe("/about");
    expect(seen.documents).toEqual(["/about"]);
    expect(seen.errors).toEqual([]);
  });

  test("a chunk that fails without a deploy is an error, not a page load", async ({ page }) => {
    const seen = await open(page);
    await page.route(isChunk, (route) => route.fulfill({ status: 500 }));
    await page.locator("#item").click();
    await expect.poll(() => seen.errors).toHaveLength(1);
    expect(seen.errors[0]).toContain("dynamically imported module");
    expect(seen.documents).toEqual([]);
    expect(await hasMark(page)).toBe(true);
    // The next click tries again.
    await page.unroute(isChunk);
    await page.locator("#about").click();
    await expect(page.locator("h1")).toHaveText("About page");
    expect(await hasMark(page)).toBe(true);
  });

  test("a page left open across two deploys loads each new build", async ({ page }) => {
    const seen = await open(page);
    await serve(apps[1]);
    await page.locator("#item").click();
    await onBuildB(page, seen);
    await hydrated(page);
    await serve(apps[2]);
    await page.locator("#revalidate").click();
    await onItem(page, "C");
    expect(seen.documents).toEqual(["/items/1?view=compact&filter=open", "/items/1?view=compact&filter=open"]);
    expect(seen.errors).toEqual([]);
  });

  test("a full load that was redirected doesn't count when the user comes back", async ({ page, context }) => {
    const seen = await open(page);
    await context.addCookies([{ name: "away", value: "1", url: server?.url ?? "" }]);
    await serve(apps[1]);
    await page.locator("#item").click();
    await expect(page.locator("h1")).toHaveText("About page");
    await hydrated(page);
    await context.clearCookies();
    await serve(apps[2]);
    await page.locator("#item").click();
    await onItem(page, "C");
    expect(seen.documents).toEqual(["/items/1?view=compact&filter=open", "/about", "/items/1?view=compact&filter=open"]);
    expect(seen.errors).toEqual([]);
  });

  /**
   * Opens `path`, then a draft with a query, hash and state of its own, then
   * Home. Back twice from there leaves a prompt open, with the browser on
   * `path` and an entry ahead of the draft's.
   */
  async function promptForBack(page: Page, path: string): Promise<Watched> {
    const seen = await open(page, path);
    const leave = page.locator("#leave");
    await page.locator("#noted").click();
    if (path.startsWith("/draft")) await leave.click();
    await expect(page).toHaveURL(`${server?.url}${noted}`);
    await page.locator("#home").click();
    await leave.click();
    await expect(page.locator("h1")).toHaveText("Home page");
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Draft A");
    await page.goBack();
    await expect(leave).toBeVisible();
    expect(page.url()).toBe(`${server?.url}${path}`);
    expect(seen.documents).toEqual([]);
    return seen;
  }

  /** One page load brought the draft back, in its own entry. */
  async function onDraft(page: Page, name: string, seen: Watched): Promise<void> {
    await expect.poll(() => hasMark(page).catch(() => true)).toBe(false);
    await hydrated(page);
    await expect(page.locator("h1")).toHaveText(`Draft ${name}`);
    expect(page.url()).toBe(`${server?.url}${noted}`);
    expect(seen.documents).toEqual(["/draft?n=1"]);
    expect(await historyState(page)).toEqual({ __idx: 1, usr: { from: "list" } });
    expect(seen.errors).toEqual([]);
  }

  // The second one differs from the draft by its hash alone.
  for (const path of ["/about", "/draft?n=1#other"]) {
    test(`a deploy found while a prompt for Back to ${path} is open loads the page the prompt is on, in its entry`, async ({ page }) => {
      const seen = await promptForBack(page, path);
      await serve(apps[1]);
      await page.locator("#revalidate").click();
      await onDraft(page, "B", seen);
      // Both neighbors are still there. The new page asks before it is left.
      await page.goForward();
      await page.locator("#leave").click();
      await expect(page.locator("h1")).toHaveText("Home page");
      expect(await historyState(page)).toMatchObject({ __idx: 2 });
      await page.goBack();
      await expect(page.locator("h1")).toHaveText("Draft B");
      expect(page.url()).toBe(`${server?.url}${noted}`);
      await page.goBack();
      await page.locator("#leave").click();
      await expect(page.locator("#leave")).toHaveCount(0);
      await expect(page.locator("h1")).toHaveText(path === "/about" ? "About page" : "Draft B");
      expect(page.url()).toBe(`${server?.url}${path}`);
      expect(await historyState(page)).toMatchObject({ __idx: 0 });
      expect(await historyState(page)).not.toHaveProperty("__skew");
      expect(seen.errors).toEqual([]);
    });

    test(`a prompt for Back to ${path} behind a cache with stale HTML loads the page once`, async ({ page }) => {
      const seen = await promptForBack(page, path);
      await staleData(page);
      await page.locator("#revalidate").click();
      await onDraft(page, "A", seen);
      // The data still comes from another build, and another load wouldn't help.
      const answer = page.waitForResponse((response) => isData(new URL(response.url())));
      await page.locator("#revalidate").click();
      await answer;
      await page.waitForTimeout(1000);
      await onDraft(page, "A", seen);
    });
  }

  test("a deploy found after a refused Back loads the page once and keeps the entry", async ({ page }) => {
    const seen = await open(page);
    await page.locator("#draft").click();
    await expect(page.locator("h1")).toHaveText("Draft A");
    await page.goBack();
    await page.locator("#stay").click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/draft");
    await serve(apps[1]);
    await page.locator("#revalidate").click();
    await expect(page.locator("h1")).toHaveText("Draft B");
    await hydrated(page);
    expect(seen.documents).toEqual(["/draft"]);
    // The mark is gone, and the entry has the index it had.
    expect(await historyState(page)).toEqual({ __idx: 1 });
    expect(seen.errors).toEqual([]);
  });

  test("a page that stays on the old build after a full load doesn't load again", async ({ page }) => {
    const seen = await openStale(page);
    await expect.poll(() => seen.documents.length).toBeGreaterThan(1);
    await expect(page.getByText("Something went wrong.")).toBeVisible();
    await page.waitForTimeout(1000);
    expect(seen.documents).toEqual(["/beside", "/beside"]);
    expect(page.url()).toBe(`${server?.url}/beside#here`);
    // A navigation from there still gets its own full load.
    await page.locator("#item").click();
    await expect(page.locator("h1")).toHaveText("Item A");
    await expect.poll(() => seen.documents).toEqual(["/beside", "/beside", "/items/1?view=compact&filter=open"]);
    expect(page.url()).toBe(`${server?.url}${target}`);
  });

  test.describe("with sessionStorage blocked", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw new DOMException("blocked", "SecurityError");
          },
        });
      });
    });

    test("a deploy loads the new build once and keeps the entry's state, Back and Forward", async ({ page }) => {
      const seen = await open(page);
      await page.locator("#about").click();
      await expect(page.locator("h1")).toHaveText("About page");
      await serve(apps[1]);
      await page.locator("#stateful").click();
      await onBuildB(page, seen);
      await hydrated(page);
      expect(await historyState(page)).toEqual({ __idx: 2, usr: { from: "list" } });
      await page.goBack();
      await expect(page.locator("h1")).toHaveText("About page");
      expect(await historyState(page)).toMatchObject({ __idx: 1 });
      await page.goBack();
      await expect(page.locator("h1")).toHaveText("Home page");
      expect(await historyState(page)).toMatchObject({ __idx: 0 });
      await page.goForward();
      await expect(page.locator("h1")).toHaveText("About page");
      await page.goForward();
      await onItem(page, "B");
      expect(await historyState(page)).toEqual({ __idx: 2, usr: { from: "list" } });
      expect(seen.errors).toEqual([]);
    });

    test("a page that stays on the old build loads once more, not for good", async ({ page }) => {
      const seen = await openStale(page);
      await expect(page.getByText("Something went wrong.")).toBeVisible();
      await page.waitForTimeout(1000);
      expect(seen.documents).toEqual(["/beside", "/beside"]);
      expect(page.url()).toBe(`${server?.url}/beside#here`);
    });

    test("a browser that refuses to keep the mark never loads the page again", async ({ page }) => {
      await page.addInitScript(() => {
        const replaceState = window.history.replaceState.bind(window.history);
        window.history.replaceState = (state: unknown, ...rest) => {
          if (JSON.stringify(state)?.includes("__skew")) throw new DOMException("refused", "SecurityError");
          replaceState(state, ...rest);
        };
      });
      const seen = await openStale(page);
      await expect(page.getByText("Something went wrong.")).toBeVisible();
      await page.waitForTimeout(1000);
      expect(seen.documents).toEqual(["/beside"]);
    });
  });
});
