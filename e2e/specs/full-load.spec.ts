// Links that end in a full page load, for a server on another build or for a
// page no route matches, with the browser's own leave prompt in between.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"os"
	"unicode/utf8"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type input struct {
	Q string \`json:"q"\`
}

type gateRule struct {
	To string \`json:"to"\`
}

var gate = gosolid.NewMiddleware(func(_ context.Context, _ *http.Request, rule gateRule) (gosolid.NoClient, gosolid.NoClient, error) {
	return gosolid.NoClient{}, gosolid.NoClient{}, gosolid.Redirect(rule.To)
})

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithBuildID(os.Getenv("BUILD_ID")), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Use("gate", gate)
	app.Handle("search", gosolid.NewLoader(func(_ context.Context, in input) (int, error) {
		return utf8.RuneCountInString(in.Q), nil
	}))
	app.Handle("away", gosolid.NewLoader(func(context.Context, struct{}) (int, error) {
		return 0, gosolid.Redirect("/signin")
	}))
	mux := http.NewServeMux()
	mux.HandleFunc("GET /signin", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte("<!doctype html><title>Sign in</title><h1>Go sign in</h1>"))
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
  "src/routes/layout.tsx": `import { Link, useRevalidator } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
export default function RootLayout(props) {
  const { revalidate } = useRevalidator();
  const [result, setResult] = createSignal("none");
  const [item, setItem] = createSignal("one");
  return (
    <>
      <nav>
        <Link to="/order" id="order" preload={false}>Order</Link>
        <Link to="/stats" id="stats" preload={false}>Stats</Link>
        <Link to="/draft" id="draft" preload={false}>Draft</Link>
        <Link to="/app" id="app-link" preload={false}>App</Link>
        <Link to="/away" id="away" preload={false}>Away</Link>
        <Link to="/search" id="long" preload={false} search={{ q: "é".repeat(1360) }}>Long</Link>
        <Link to="/items/[id]" id="item" preload="viewport" params={{ id: item() }}>Item</Link>
        <button id="retarget" onClick={() => setItem("two")}>Retarget</button>
        <button id="back-to-one" onClick={() => setItem("one")}>One</button>
        <button id="hold" onClick={() => window.addEventListener("beforeunload", (event) => event.preventDefault())}>Hold</button>
        <button id="revalidate" onClick={() => revalidate().then(() => setResult("resolved"), (error) => setResult(error.name))}>Revalidate</button>
      </nav>
      <p id="result">{result()}</p>
      <main>{props.children}</main>
    </>
  );
}
`,
  "src/routes/order/page.tsx": `export default () => <h1>Order page</h1>;\n`,
  "src/routes/stats/page.tsx": `export default () => <h1>Stats page</h1>;\n`,
  "src/routes/items/[id]/page.tsx": `export default () => <h1>Item page</h1>;\n`,
  "src/routes/draft/page.tsx": `import { useBeforeLeave } from "@lunarhue/gosolid/router";
export default function DraftPage() {
  useBeforeLeave((event) => { if (!confirm("Discard?")) event.preventDefault(); });
  return <h1>Draft page</h1>;
}
`,
  "src/routes/app/page.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { gate: { to: "/signin" } } });
export default () => <h1>App page</h1>;
`,
  "src/routes/away/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { away: call("away", {}) } });
export default (props) => <h1>Away page {props.data.away.data()}</h1>;
`,
  "src/routes/search/page.tsx": `import { call, defineRoute, query } from "@lunarhue/gosolid";
import * as v from "valibot";
export const route = defineRoute({ search: v.object({ q: v.optional(v.string()) }), data: { count: call("search", { q: query("q") }) } });
export default (props) => <h1>Found {props.data.count.data()}</h1>;
`,
};

const binary = (app: string): string => join(app, "bin", process.platform === "win32" ? "server.exe" : "server");

test.skip(process.env["E2E_BASE_URL"] !== undefined, "Starts its own servers, so it needs a local toolchain.");

test.describe("a full page load", () => {
  // In order, since they share a port, and each runs when one before it fails.
  test.describe.configure({ mode: "default" });

  let app = "";
  let port = 0;
  let server: StartedServer | undefined;

  async function serve(build: string): Promise<void> {
    await server?.stop();
    server = undefined;
    server = await startBinary(binary(app), port, "/order", { BUILD_ID: build });
  }

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    port = await freePort();
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-full-load-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    execFileSync("go", ["build", "-o", binary(app), `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
  });

  test.afterAll(async () => {
    await server?.stop();
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  /** Opens `path` on build a, and answers prompts with `accept`. Returns the kinds of prompts shown. */
  async function open(page: Page, path: string, accept: (kind: string) => boolean = () => true): Promise<string[]> {
    await serve("a");
    const prompts: string[] = [];
    page.on("dialog", (dialog) => {
      prompts.push(dialog.type());
      void (accept(dialog.type()) ? dialog.accept() : dialog.dismiss());
    });
    await page.goto(`${server?.url}${path}`);
    await hydrated(page);
    await markWindow(page);
    return prompts;
  }

  const at = (path: string): string => `${server?.url}${path}`;

  test("cancelled after a deploy leaves the URL on the page on screen, each time", async ({ page }) => {
    const prompts = await open(page, "/order", () => false);
    await page.locator("#hold").click();
    await serve("b");
    for (let clicks = 1; clicks <= 2; clicks += 1) {
      await page.locator("#stats").click();
      await expect.poll(() => prompts).toHaveLength(clicks);
      await expect(page).toHaveURL(at("/order"));
      await expect(page.locator("h1")).toHaveText("Order page");
    }
    expect(prompts).toEqual(["beforeunload", "beforeunload"]);
    expect(await hasMark(page)).toBe(true);
  });

  test("cancelled after Back stays on the page on screen", async ({ page }) => {
    await open(page, "/stats", () => false);
    await page.locator("#order").click();
    await expect(page.locator("h1")).toHaveText("Order page");
    await page.locator("#hold").click();
    await serve("b");
    // Long enough for the cache to let go of the page before.
    await page.waitForTimeout(10_500);
    const prompt = page.waitForEvent("dialog");
    await page.evaluate(() => window.history.back());
    await prompt;
    await expect(page).toHaveURL(at("/order"));
    await expect(page.locator("h1")).toHaveText("Order page");
  });

  test("accepted after a deploy shows the destination, with the page before behind it", async ({ page }) => {
    const prompts = await open(page, "/order");
    await page.locator("#hold").click();
    await serve("b");
    await page.locator("#stats").click();
    await expect(page.locator('meta[name="gosolid-build-id"]')).toHaveAttribute("content", "b");
    await expect(page.locator("h1")).toHaveText("Stats page");
    await expect(page).toHaveURL(at("/stats"));
    expect(prompts).toEqual(["beforeunload"]);
    await page.goBack();
    await expect(page.locator("h1")).toHaveText("Order page");
    await expect(page).toHaveURL(at("/order"));
  });

  test("asks nothing more once a leave listener agreed", async ({ page }) => {
    const prompts = await open(page, "/draft");
    await serve("b");
    await page.locator("#stats").click();
    await expect(page.locator('meta[name="gosolid-build-id"]')).toHaveAttribute("content", "b");
    await expect(page).toHaveURL(at("/stats"));
    expect(prompts).toEqual(["confirm"]);
  });

  test("cancelled in a revalidation rejects it", async ({ page }) => {
    await open(page, "/order", () => false);
    await page.locator("#hold").click();
    await serve("b");
    await page.locator("#revalidate").click();
    await expect(page.locator("#result")).toHaveText("DataLoadError");
    await expect(page).toHaveURL(at("/order"));
    expect(await hasMark(page)).toBe(true);
  });

  for (const [name, link] of [
    ["middleware", "#app-link"],
    ["a loader", "#away"],
  ] as const) {
    test(`follows a redirect from ${name} to a page the app has no route for`, async ({ page }) => {
      await open(page, "/order");
      await page.locator(link).click();
      await expect(page.locator("h1")).toHaveText("Go sign in");
      await expect(page).toHaveURL(at("/signin"));
      await page.goBack();
      await expect(page.locator("h1")).toHaveText("Order page");
      await expect(page).toHaveURL(at("/order"));
    });
  }

  test("isn't needed for a long URL of escaped text", async ({ page }) => {
    await open(page, "/order");
    await page.locator("#long").click();
    await expect(page.locator("h1")).toHaveText("Found 1360");
    expect(page.url().length - at("").length).toBeGreaterThan(8100);
    expect(await hasMark(page)).toBe(true);
    await page.reload();
    await expect(page.locator("h1")).toHaveText("Found 1360");
  });

  test("a visible viewport link preloads each target once", async ({ page }) => {
    const asked: (string | null)[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/_data") asked.push(url.searchParams.get("path"));
    });
    await open(page, "/order");
    await expect.poll(() => asked).toEqual(["/items/one"]);
    await page.locator("#retarget").click();
    await expect.poll(() => asked).toEqual(["/items/one", "/items/two"]);
    await page.locator("#back-to-one").click();
    await page.waitForTimeout(500);
    expect(asked).toEqual(["/items/one", "/items/two"]);
  });
});
