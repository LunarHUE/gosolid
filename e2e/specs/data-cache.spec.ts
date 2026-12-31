// The router's cache in a production build: a failed loader is asked again on
// the next visit, and routes under one layout agree on its newest data. The
// spec builds an app of its own, whose loaders count their calls and fail
// when told to.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const layout = (b: string): string => `import { call, defineRoute, optional } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { a: call("a.get", {}), b: ${b} } });
export default function Layout(props) {
  return (
    <section>
      <h1>{props.data.a.data()} {props.data.b.data() ?? "-"} {props.data.b.status()}</h1>
      <button type="button" onClick={() => props.data.b.retry()}>Retry</button>
      {props.children}
    </section>
  );
}
`;

const page = (name: string): string => `export default () => <p>${name}</p>;
`;

const paths = ["/", "/item", "/missing", "/shop/one", "/shop/two", "/shop/three", "/req/one", "/req/two", "/req/three"];

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"fmt"
	"log"
	"net/http"
	"sync"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

var (
	mu      sync.Mutex
	calls   = map[string]int{}
	failing = map[string]bool{}
)

// loader answers with its name and how many times it ran, such as b2.
func loader(name string, failure error) gosolid.Endpoint {
	return gosolid.NewLoaderNoInput(func(context.Context) (string, error) {
		mu.Lock()
		defer mu.Unlock()
		calls[name]++
		if failing[name] {
			return "", failure
		}
		return fmt.Sprintf("%s%d", name, calls[name]), nil
	})
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("a.get", loader("a", errors.New("a is down")))
	app.Handle("b.get", loader("b", errors.New("b is down")))
	app.Handle("item.get", loader("item", errors.New("item is down")))
	app.Handle("missing.get", loader("missing", gosolid.ErrNotFound))
	mux := http.NewServeMux()
	mux.HandleFunc("POST /failing/{name}/{on}", func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		failing[r.PathValue("name")] = r.PathValue("on") == "true"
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
      <nav>${paths.map((path) => `<Link to="${path}" preload={false}>${path}</Link>`).join(" ")}</nav>
      <Link to="/item" id="hover">hover item</Link>
      <main>{props.children}</main>
    </>
  );
}
`,
  "src/routes/error.tsx": `export default (props) => <button type="button" id="reset" onClick={() => props.reset()}>failed</button>;
`,
  "src/routes/not-found.tsx": page("not found"),
  "src/routes/page.tsx": page("home"),
  ...Object.fromEntries(
    ["item", "missing"].map((name) => [
      `src/routes/${name}/page.tsx`,
      `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("${name}.get", {}) } });
export default (props) => <p>{props.data.item.data()}</p>;
`,
    ]),
  ),
  "src/routes/shop/layout.tsx": layout(`optional(call("b.get", {}))`),
  "src/routes/req/layout.tsx": layout(`call("b.get", {})`),
  ...Object.fromEntries(paths.slice(3).map((path) => [`src/routes${path}/page.tsx`, page(path)])),
};

const go = (tab: Page, path: string): Promise<void> => tab.locator("nav").getByRole("link", { name: path, exact: true }).click();
const shows = async (tab: Page, path: string, heading: string | RegExp): Promise<void> => {
  await expect(tab.locator("main p")).toHaveText(path);
  await expect(tab.locator("h1")).toHaveText(heading);
};

test.describe("the data cache in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "default" });

  let app = "";
  let binary = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-data-cache-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
    execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
  });

  test.beforeEach(async ({ page: tab }) => {
    // A server per test, so the loaders count from 1.
    server = await startBinary(binary, await freePort(), "/");
    await tab.clock.install();
  });

  test.afterEach(async () => {
    await server?.stop();
  });

  test.afterAll(() => {
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  /** Loads `path` cold. Returns the `/_data` requests from then on, as `path` or `path skip=levels`. */
  const open = async (tab: Page, path: string): Promise<string[]> => {
    const requests: string[] = [];
    tab.on("request", (request) => {
      const { pathname, searchParams } = new URL(request.url());
      const skip = searchParams.get("skip");
      if (pathname === "/_data") requests.push(`${searchParams.get("path")}${skip === null ? "" : ` skip=${skip}`}`);
    });
    await tab.goto(`${server?.url ?? ""}${path}`);
    await hydrated(tab);
    return requests;
  };
  const failing = async (tab: Page, name: string, on: boolean): Promise<void> => {
    expect((await tab.request.post(`${server?.url ?? ""}/failing/${name}/${on}`)).ok()).toBe(true);
  };

  for (const [name, path, failure] of [
    ["item", "/item", "failed"],
    ["missing", "/missing", "not found"],
  ] as const) {
    for (const cold of [false, true]) {
      test(`${path} asks Go again after it failed on ${cold ? "a cold load" : "a navigation"}`, async ({ page: tab }) => {
        await failing(tab, name, true);
        const requests = await open(tab, cold ? path : "/");
        if (!cold) await go(tab, path);
        await expect(tab.locator("main")).toHaveText(failure);
        await failing(tab, name, false);
        await go(tab, "/");
        await expect(tab.locator("main")).toHaveText("home");
        await go(tab, path);
        await expect(tab.locator("main")).toHaveText(new RegExp(`^${name}\\d$`));
        const loaded = requests.length;

        // The page that loaded is reused.
        await go(tab, "/");
        await expect(tab.locator("main")).toHaveText("home");
        await go(tab, path);
        await expect(tab.locator("main")).toHaveText(new RegExp(`^${name}\\d$`));
        expect(requests).toHaveLength(loaded);
      });
    }
  }

  test("a click asks Go again after the hover's preload failed, and reuses one that loaded", async ({ page: tab }) => {
    for (const fails of [true, false]) {
      await failing(tab, "item", fails);
      const requests = await open(tab, "/");
      const preloaded = tab.waitForResponse((response) => new URL(response.url()).pathname === "/_data");
      await tab.locator("#hover").hover();
      await tab.clock.runFor(100);
      await (await preloaded).finished();
      await failing(tab, "item", false);
      await tab.locator("#hover").click();
      await expect(tab.locator("main")).toHaveText(/^item\d$/);
      expect(requests).toEqual(fails ? ["/item", "/item"] : ["/item"]);
      tab.removeAllListeners("request");
    }
  });

  for (const base of ["/shop", "/req"]) {
    const loaded = /^a\d b\d success$/;

    test(`a sibling under ${base} loads the layout again after it failed`, async ({ page: tab }) => {
      const requests = await open(tab, `${base}/one`);
      await go(tab, `${base}/two`);
      await shows(tab, `${base}/two`, loaded);
      await go(tab, "/");
      await expect(tab.locator("main")).toHaveText("home");
      await tab.clock.fastForward(11_000);
      await failing(tab, "b", true);
      await go(tab, `${base}/one`);
      if (base === "/shop") await shows(tab, `${base}/one`, /^a\d - error$/);
      else await expect(tab.locator("#reset")).toBeVisible();
      const before = requests.length;

      await go(tab, `${base}/two`);
      if (base === "/shop") await shows(tab, `${base}/two`, /^a\d - error$/);
      else await expect(tab.locator("#reset")).toBeVisible();
      await expect.poll(() => requests.slice(before)).toEqual([`${base}/two`]);

      await failing(tab, "b", false);
      await go(tab, `${base}/one`);
      await shows(tab, `${base}/one`, loaded);
    });

    test(`a cached sibling under ${base} keeps the layout's newer data`, async ({ page: tab }) => {
      const requests = await open(tab, `${base}/one`);
      // The server wrote the status before the loader was done, so only the values count here.
      await shows(tab, `${base}/one`, /^a1 b1 /);
      // The first visit loads the layout again: Go is asked before the browser has the route's chunk.
      await go(tab, `${base}/two`);
      await shows(tab, `${base}/two`, loaded);
      const heading = tab.locator("h1");
      const visited = (await heading.textContent()) ?? "";
      await go(tab, `${base}/one`);
      await shows(tab, `${base}/one`, visited);

      await tab.getByRole("button", { name: "Retry" }).click();
      await expect(heading).toHaveText(loaded);
      await expect(heading).not.toHaveText(visited);
      const retried = (await heading.textContent()) ?? "";
      const before = requests.length;
      await go(tab, `${base}/two`);
      await shows(tab, `${base}/two`, retried);
      expect(requests).toHaveLength(before);
    });
  }
});
