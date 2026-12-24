// A deploy that replaces a lazy route's chunk while a page of the old build is
// open. The spec builds one small app twice and swaps the binaries on a port.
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
	log.Fatal(http.ListenAndServe(*addr, app))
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
      <nav>
        <Link to="/" id="home" preload={false}>Home</Link>
        <Link to="/about" id="about" preload={false}>About</Link>
        <Link to="/items/[id]" id="item" preload={false} params={{ id: "1" }} search={{ view: "compact", filter: "open" }} hash="details">Item</Link>
        <Link to="/items/[id]" id="other" preload={false} params={{ id: "1" }} search={{ view: "full", filter: "done" }}>Other</Link>
      </nav>
      <main>{props.children}</main>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default () => <h1>Home page</h1>;\n`,
  "src/routes/about/page.tsx": `export default () => <h1>About page</h1>;\n`,
  // The query param \`view\` is the page's own; the loader reads only \`filter\`.
  "src/routes/items/[id]/page.tsx": `import { cap, defineRoute, query } from "@lunarhue/gosolid";
import * as v from "valibot";
export const route = defineRoute({ search: v.object({ view: v.string() }), data: { item: cap("item.get", { filter: query("filter") }) } });
export default function ItemPage(props) {
  return <><h1>Item ${build}</h1><p id="details">{props.data.item.data()} view={props.search().view}</p></>;
}
`,
  // Go gives the second view no context, so each page load asks /_data for it.
  "src/routes/beside/page.tsx": `import { createMemoryHistory, RouterView } from "@lunarhue/gosolid/router";
export default () => <><h1>Beside page</h1><RouterView name="side" history={createMemoryHistory(["/about"])} fallback={<p>waiting</p>} /></>;
`,
});

const target = "/items/1?view=compact&filter=open#details";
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
    test.setTimeout(240_000);
    port = await freePort();
    build("A");
    build("B");
  });

  test.afterAll(async () => {
    await server?.stop();
    for (const app of apps) rmSync(app, { recursive: true, force: true });
  });

  async function onBuildB(page: Page, seen: Watched): Promise<void> {
    await expect(page.locator("h1")).toHaveText("Item B");
    await expect(page.locator("#details")).toHaveText("filter=open view=compact");
    expect(page.url()).toBe(`${server?.url}${target}`);
    expect(await hasMark(page)).toBe(false);
    expect(seen.documents).toEqual(["/items/1?view=compact&filter=open"]);
    expect(seen.errors).toEqual([]);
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

  test("a page that stays on the old build after a full load doesn't load again", async ({ page }) => {
    await serve(apps[0]);
    const seen = watch(page);
    // As behind a cache that keeps serving the old build's HTML.
    await page.route(isData, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "x-build-id": "newer" } });
    });
    await page.goto(`${server?.url}/beside#here`);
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
});
