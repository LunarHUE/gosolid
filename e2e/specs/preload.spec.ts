// What a preload loaded serves the navigation after it: the data of a route
// whose chunk wasn't in yet, and a .client.tsx component another route
// imports too. Runs a small app in production and under Vite.
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { startDevApp, type DevApp } from "../dev-app.ts";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");
const run = promisify(execFile);

const main = `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"net/url"
	"os"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type listInput struct {
	Sort   string \`json:"sort"\`
	Status string \`json:"status"\`
}

type rowsInput struct {
	Q string \`json:"q"\`
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
	)
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("shipment.list", gosolid.NewLoader(func(_ context.Context, in listInput) (string, error) {
		return in.Status + " by " + in.Sort, nil
	}))
	// Reads a query param no loader does.
	tenant := gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ struct{}) (string, string, error) {
		name := r.URL.Query().Get("tenant")
		if name == "" {
			name = "nobody"
		}
		return name, name, nil
	})
	app.Use("tenant", tenant)
	app.Handle("rows.list", gosolid.NewLoader(func(ctx context.Context, in rowsInput) (string, error) {
		name, _ := tenant.FromContext(ctx)
		return "rows " + in.Q + " of " + name, nil
	}))
	// Sends the client no context, so only its loaders show what it saw.
	account := gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ struct{}) (string, gosolid.NoClient, error) {
		return "account " + r.URL.Query().Get("tenant"), gosolid.NoClient{}, nil
	})
	app.Use("account", account)
	app.Handle("account.get", gosolid.NewLoaderNoInput(func(ctx context.Context) (string, error) {
		name, _ := account.FromContext(ctx)
		return name, nil
	}))
	app.AllowClientMeta("frame")
	// The drawer at ?p=. Its middleware sees the page's query, not its own.
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.EscapedPath()}}
		u, err := url.Parse(r.URL.Query().Get("p"))
		if err != nil || u.Scheme != "" || u.Host != "" {
			return views
		}
		if path, err := gosolid.ValidatePath(u.EscapedPath()); err == nil {
			views = append(views, gosolid.ViewRequest{Name: "drawer", Path: path, Search: &u.RawQuery})
		}
		return views
	})
	log.Fatal(http.ListenAndServe(*addr, app))
}
`;

const links = {
  unsorted: `{ status: "booked", sort: "weight" }`,
  sorted: `{ sort: "weight", status: "booked" }`,
  "client-only": `{ sort: "weight", status: "booked", view: "compact" }`,
};

const widget = (word: string): string => `export default function Widget(props: { readonly name: string }) {
  return <b class="widget">${word} {props.name} {document.documentElement.tagName}</b>;
}
`;

// Counts the fallbacks it creates, since one can come and go within a frame.
const widgetPage = (name: string, path: string): string => `import Widget from "${path}/components/widget.client";
import { createSignal } from "solid-js";
function Fallback() {
  if (typeof window !== "undefined") window.__fallbacks = (window.__fallbacks ?? 0) + 1;
  return <i class="fallback">waiting</i>;
}
export default function WidgetPage() {
  const [shown, setShown] = createSignal(${name === "dest"});
  return (
    <section>
      <h1>${name}</h1>
      <button type="button" id="load" onClick={() => void Widget.preload().then(() => (document.body.dataset.loaded = "true"))}>load</button>
      <button type="button" id="show" onClick={() => setShown(true)}>show</button>
      {shown() ? <Widget name="${name}" fallback={<Fallback />} /> : null}
    </section>
  );
}
`;

const files: Readonly<Record<string, string>> = {
  "src/routes/layout.tsx": `import { createQueryViewHistory, Link, RouterView, useRouter } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  const drawer = createQueryViewHistory(useRouter().history, "p");
  return (
    <>
      <nav>
        <Link to="/" id="home" preload={false}>home</Link>
        <Link to="/dest" id="dest" preload={false}>dest</Link>
        ${Object.entries(links)
          .map(([id, search]) => `<Link to="/shipments" id="${id}" search={${search}}>${id}</Link>`)
          .join("\n        ")}
        ${["a", "b"].map((name) => `<Link to="/rows" id="tenant-${name}" search={{ q: "1", tenant: "${name}" }}>${name}</Link>`).join("\n        ")}
        <Link to="/rows" id="rows-b" search={{ q: "1", tenant: "b" }} preload={false}>rows b</Link>
        <Link to="/metered/[id]" params={{ id: "a" }} id="metered-b" search={{ tenant: "b" }} preload={false}>metered b</Link>
        <Link to="/account" id="account-b" search={{ tenant: "b" }} preload={false}>account b</Link>
        <Link to="/framed" id="framed-b" search={{ tenant: "b" }} preload={false}>framed b</Link>
        <Link to="/metered/[id]" params={{ id: "x" }} id="metered-x" preload={false}>metered x</Link>
      </nav>
      <main>{props.children}</main>
      <aside><RouterView name="drawer" history={drawer} /></aside>
    </>
  );
}
`,
  "src/routes/page.tsx": widgetPage("home", ".."),
  "src/routes/dest/page.tsx": widgetPage("dest", "../.."),
  "src/routes/shipments/page.tsx": `import { call, defineRoute, query } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { list: call("shipment.list", { sort: query("sort"), status: query("status") }) } });
export default (props) => <h1>{props.data.list.data()}</h1>;
`,
  "src/routes/rows/page.tsx": `import { call, defineRoute, query } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { tenant: {} }, data: { rows: call("rows.list", { q: query("q") }) } });
export default (props) => <h1>{props.data.rows.data()}, {props.context.tenant}</h1>;
`,
  "src/routes/metered/[id]/page.tsx": `import { call, defineRoute, param } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { tenant: {} }, data: { rows: call("rows.list", { q: param("id") }) } });
export default (props) => <h1>{props.data.rows.data()}, {props.context.tenant}</h1>;
`,
  "src/routes/account/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { account: {}, frame: "wide" }, data: { name: call("account.get", {}) } });
export default (props) => <h1>{props.data.name.data()}</h1>;
`,
  "src/routes/framed/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { frame: "wide" }, data: { list: call("shipment.list", { sort: "a", status: "b" }) } });
export default (props) => <h1>{props.data.list.data()}</h1>;
`,
  "src/components/widget.client.tsx": widget("first"),
};

/** Lists the `/_data` paths the page asks for from now on. */
const dataRequests = (page: Page): string[] => {
  const requests: string[] = [];
  page.on("request", (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname === "/_data") requests.push(searchParams.get("path") ?? "");
  });
  return requests;
};
/** Opens the home page and lists the `/_data` paths it asks for from then on. */
const open = async (page: Page, url: string): Promise<string[]> => {
  await page.goto(url);
  await hydrated(page);
  return dataRequests(page);
};
/**
 * What tenant b's rows may show. No loader reads tenant, so `/_data` can be
 * asked without it, and then the middleware answers nobody.
 */
const tenantB = /^rows 1 of (nobody, nobody|b, b)$/;
/** Opens tenant a's rows from the server, which hydrate without a `/_data` request, and lists the ones after. */
const openTenantA = async (page: Page, url: string): Promise<string[]> => {
  const requests = dataRequests(page);
  await page.goto(new URL("/rows?q=1&tenant=a", url).href);
  await hydrated(page);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("h1")).toHaveText("rows 1 of a, a");
  expect(requests).toEqual([]);
  await markWindow(page);
  return requests;
};
const fallbacks = (page: Page): Promise<unknown> => page.evaluate(() => Reflect.get(window, "__fallbacks") ?? 0);

test.describe("what a preload loaded serves the next page", () => {
  // One worker, so the app builds once, and edits don't run beside other tests.
  test.describe.configure({ mode: "default" });

  let work = "";
  let production: StartedServer | undefined;
  let dev: DevApp | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    work = mkdtempSync(join(EXAMPLE, ".e2e-preload-"));
    cpSync(join(EXAMPLE, "package.json"), join(work, "package.json"));
    const sources = {
      ...files,
      "main.go": main,
      "tsconfig.json": JSON.stringify({ extends: "../tsconfig.json" }),
      "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
export default { plugins: [gosolid(), solid({ ssr: true })] };
`,
    };
    for (const [file, text] of Object.entries(sources)) {
      mkdirSync(dirname(join(work, file)), { recursive: true });
      writeFileSync(join(work, file), text);
    }
    await run(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: work });
    const binary = (name: string): string => join(work, "bin", process.platform === "win32" ? `${name}.exe` : name);
    await run("go", ["build", "-o", binary("server"), `./${basename(work)}`], { cwd: EXAMPLE });
    await run("go", ["build", "-tags", "gosolid_dev", "-o", binary("dev"), `./${basename(work)}`], { cwd: EXAMPLE });
    production = await startBinary(binary("server"), await freePort(), "/");
    dev = await startDevApp(files, { binary: binary("dev") });
  });

  test.afterAll(async () => {
    await Promise.all([production?.stop(), dev?.stop()]);
    if (work !== "") rmSync(work, { recursive: true, force: true });
  });

  for (const [mode, url] of [
    ["production", () => production?.url ?? ""],
    ["dev", () => dev?.vite ?? ""],
  ] as const) {
    for (const id of Object.keys(links)) {
      for (const loaded of [false, true]) {
        test(`${mode}: a click on the ${id} link reuses the hover's data with the chunk ${loaded ? "loaded" : "not loaded"}`, async ({ page }) => {
          const requests = await open(page, url());
          await markWindow(page);
          if (loaded) {
            // Another query, so its data is no use to the link.
            await page.evaluate(() => {
              history.pushState(null, "", "/shipments?sort=x&status=y");
              dispatchEvent(new PopStateEvent("popstate"));
            });
            await expect(page.locator("h1")).toHaveText("y by x");
            await page.locator("#home").click();
            await expect(page.locator("h1")).toHaveText("home");
            requests.length = 0;
          }
          const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/_data");
          await page.locator(`#${id}`).hover();
          await (await answered).finished();
          await page.waitForLoadState("networkidle");
          expect(requests).toHaveLength(1);
          await page.locator(`#${id}`).click();
          await expect(page.locator("h1")).toHaveText("booked by weight");
          await page.waitForLoadState("networkidle");
          expect(requests).toHaveLength(1);
          expect(await hasMark(page)).toBe(true);
          expect(new URL(page.url()).searchParams.get("view")).toBe(id === "client-only" ? "compact" : null);
        });
      }
    }

    test(`${mode}: a preload never fills a page with another query's middleware context`, async ({ page }) => {
      const requests = await open(page, url());
      const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/_data");
      await page.locator("#tenant-a").hover();
      await (await answered).finished();
      expect(requests).toEqual(["/rows?q=1"]);
      for (const id of ["tenant-b", "home", "tenant-a", "tenant-b"]) {
        await page.locator(`#${id}`).click();
        await expect(page.locator("h1")).toHaveText(id === "home" ? "home" : "rows 1 of nobody, nobody");
      }
    });

    test(`${mode}: a click that changes only a middleware's query param replaces the server's data and context`, async ({ page }) => {
      const requests = await openTenantA(page, url());
      await page.locator("#tenant-b").click();
      await expect(page).toHaveURL(/\/rows\?q=1&tenant=b$/);
      await expect(page.locator("h1")).toHaveText(tenantB);
      expect(requests).not.toHaveLength(0);
      for (const path of requests) expect(path).toMatch(/^\/rows\?q=1(&tenant=b)?$/);
      expect(await hasMark(page)).toBe(true);
    });

    test(`${mode}: the server's data and context for one middleware query stay gone after leaving and returning to another`, async ({ page }) => {
      const requests = await openTenantA(page, url());
      // The test above checks the first click, so this one gets to the return even when that fails.
      await page.locator("#tenant-b").click();
      await expect(page).toHaveURL(/\/rows\?q=1&tenant=b$/);
      for (const away of ["home", "tenant-a", "home"]) {
        await page.locator(`#${away}`).click();
        await expect(page).toHaveURL(away === "home" ? /\/$/ : /\/rows\?q=1&tenant=a$/);
        if (away === "home") await expect(page.locator("h1")).toHaveText("home");
        await page.locator("#tenant-b").click();
        await expect(page).toHaveURL(/\/rows\?q=1&tenant=b$/);
        await expect(page.locator("h1")).toHaveText(tenantB);
      }
      for (const path of requests) if (path !== "/") expect(path).toMatch(/^\/rows\?q=1(&tenant=[ab])?$/);
      expect(await hasMark(page)).toBe(true);
    });

    test(`${mode}: a middleware that sends no context keeps the server's data to its query, and client-only meta doesn't`, async ({ page }) => {
      for (const { path, before, after, asked } of [
        { path: "account", before: "account a", after: /^account b?$/, asked: 1 },
        { path: "framed", before: "b by a", after: "b by a", asked: 0 },
      ]) {
        for (const from of [`/${path}?tenant=a`, `/?tenant=a&p=/${path}`]) {
          await page.goto(new URL(from, url()).href);
          await hydrated(page);
          await expect(page.locator(from.startsWith("/?") ? "aside h1" : "main h1")).toHaveText(before);
          await page.waitForLoadState("networkidle");
          const requests = dataRequests(page);
          await page.locator(`#${path}-b`).click();
          await expect(page).toHaveURL(new URL(`/${path}?tenant=b`, url()).href);
          await expect(page.locator("main h1")).toHaveText(after);
          await page.waitForLoadState("networkidle");
          expect(requests).toHaveLength(asked);
          page.removeAllListeners("request");
        }
      }
    });

    test(`${mode}: an id ending in encoded hashes stays distinct from a query scope`, async ({ page }) => {
      await page.goto(new URL("/metered/x%23%23", url()).href);
      await hydrated(page);
      await expect(page.locator("main h1")).toHaveText("rows x## of nobody, nobody");
      await markWindow(page);
      await page.locator("#metered-x").click();
      await expect(page).toHaveURL(new URL("/metered/x", url()).href);
      await expect(page.locator("main h1")).toHaveText("rows x of nobody, nobody");
      expect(await hasMark(page)).toBe(true);
    });

    // Go runs every view's middleware with the page's query, so a drawer
    // hydrates with tenant a whatever its own path says.
    for (const { name, from, hydratedPage, drawer, link, to, shown, asked } of [
      {
        name: "whose own query names the next tenant",
        from: `/metered/a?tenant=a&p=${encodeURIComponent("/metered/a?tenant=b")}`,
        hydratedPage: "rows a of a, a",
        drawer: "rows a of a, a",
        link: "#metered-b",
        to: "/metered/a?tenant=b",
        shown: /^rows a of (nobody, nobody|b, b)$/,
        asked: /^\/metered\/a(\?tenant=b)?$/,
      },
      {
        name: "beside a page without middleware",
        from: `/?tenant=a&p=${encodeURIComponent("/rows?q=1")}`,
        hydratedPage: "home",
        drawer: "rows 1 of a, a",
        link: "#rows-b",
        to: "/rows?q=1&tenant=b",
        shown: tenantB,
        asked: /^\/rows\?q=1(&tenant=b)?$/,
      },
    ]) {
      test(`${mode}: a page never takes the server's data and context from a drawer ${name}`, async ({ page }) => {
        const requests = dataRequests(page);
        await page.goto(new URL(from, url()).href);
        await hydrated(page);
        await page.waitForLoadState("networkidle");
        await expect(page.locator("main h1")).toHaveText(hydratedPage);
        await expect(page.locator("aside h1")).toHaveText(drawer);
        expect(requests, "hydration asks for nothing").toEqual([]);
        await markWindow(page);

        await page.locator(link).click();
        await expect(page).toHaveURL(new URL(to, url()).href);
        await expect(page.locator("aside h1")).toHaveCount(0);
        await expect(page.locator("main h1")).toHaveText(shown);
        expect(requests).not.toHaveLength(0);
        for (const path of requests) expect(path).toMatch(asked);
        expect(await hasMark(page)).toBe(true);
      });
    }

    test(`${mode}: a component one page preloaded shows at once on another that imports it`, async ({ page }) => {
      await open(page, url());
      await page.locator("#load").click();
      await expect(page.locator("body")).toHaveAttribute("data-loaded", "true");
      await page.locator("#dest").click();
      await expect(page.locator("main .widget")).toHaveText("first dest HTML");
      expect(await fallbacks(page)).toBe(0);
    });

    test(`${mode}: a component that mounted on one page shows at once on another`, async ({ page }) => {
      await open(page, url());
      await page.locator("#show").click();
      await expect(page.locator("main .widget")).toHaveText("first home HTML");
      expect(await fallbacks(page)).toBe(1);
      await page.locator("#dest").click();
      await expect(page.locator("main .widget")).toHaveText("first dest HTML");
      expect(await fallbacks(page)).toBe(1);
    });

    test(`${mode}: a component nothing loaded yet still shows its fallback`, async ({ page }) => {
      await open(page, url());
      await page.locator("#dest").click();
      await expect(page.locator("main .widget")).toHaveText("first dest HTML");
      expect(await fallbacks(page)).toBe(1);
    });
  }

  // The client tries a drawer's chunk twice before it hydrates, and once more after.
  for (const { failures, name } of [
    { failures: 1, name: "fails once" },
    { failures: 2, name: "still fails when the page hydrates" },
    { failures: 3, name: "fails until the next click" },
  ]) {
    for (const extra of ["", "&x=1"]) {
      test(`production: a drawer at /rows?q=1${extra} whose chunk ${name} shows once and leaves nothing behind`, async ({ page }) => {
        // The build's own record of its chunks.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const manifest = JSON.parse(readFileSync(join(work, "dist/client/.vite/manifest.json"), "utf8")) as Record<string, { readonly file: string } | undefined>;
        const chunk = manifest["src/routes/rows/page.tsx"]?.file;
        expect(chunk).toBeDefined();
        let asked = 0;
        await page.route(`**/${chunk}`, (route) => ((asked += 1) <= failures ? route.abort() : route.continue()));

        const requests = dataRequests(page);
        await page.goto(new URL(`/?tenant=a&p=${encodeURIComponent(`/rows?q=1${extra}`)}`, production?.url).href);
        await hydrated(page);
        await page.waitForLoadState("networkidle");
        expect(asked).toBe(Math.min(failures + 1, 3));
        await expect(page.locator("main h1")).toHaveText("home");
        await expect(page.locator("aside h1")).toHaveCount(1);
        await expect(page.locator("aside h1")).toHaveText("rows 1 of a, a");
        // After the last failure the view asks whether the server runs another build.
        if (failures < 3) expect(requests, "hydration asks for nothing").toEqual([]);
        requests.length = 0;
        await markWindow(page);

        await page.locator("#rows-b").click();
        await expect(page).toHaveURL(new URL("/rows?q=1&tenant=b", production?.url).href);
        await expect(page.locator("aside h1")).toHaveCount(0);
        await expect(page.locator("main h1")).toHaveText(tenantB);
        expect(requests).not.toHaveLength(0);
        for (const path of requests) expect(path).toMatch(/^\/rows\?q=1(&tenant=b)?$/);
        expect(await hasMark(page)).toBe(true);
      });
    }
  }

  test("dev: a page opened after an edit gets the new component", async ({ page }) => {
    await open(page, dev?.vite ?? "");
    await markWindow(page);
    await page.locator("#show").click();
    await expect(page.locator("main .widget")).toHaveText("first home HTML");
    const file = join(dev?.dir ?? "", "src/components/widget.client.tsx");
    writeFileSync(file, widget("second"));
    await expect(page.locator("main .widget")).toHaveText("second home HTML");
    await page.locator("#dest").click();
    await expect(page.locator("main .widget")).toHaveText("second dest HTML");
    // A module that exports more than components can't take its own update, so the pages that import it do.
    writeFileSync(file, `export const version = Math.random();\n${widget("third")}`);
    await expect(page.locator("main .widget")).toHaveText("third dest HTML");
    await page.locator("#home").click();
    await page.locator("#show").click();
    await expect(page.locator("main .widget")).toHaveText("third home HTML");
  });
});
