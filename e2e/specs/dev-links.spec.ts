// Links and leave listeners under the Vite dev server, where Go renders each
// page from a bundle with that page's route alone: hrefs follow the
// trailing-slash policy, the active link is marked, and guarding a named view
// logs no warning.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { startDevApp, type DevApp } from "../dev-app.ts";

test.describe.configure({ mode: "default" });

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const main = `package main

import (
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(
		gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})),
		gosolid.WithTrailingSlash(gosolid.TrailingSlash(os.Getenv("TRAILING_SLASH"))),
	)
	if err != nil {
		log.Fatal(err)
	}
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.EscapedPath()}}
		if path, err := gosolid.ValidatePath(r.URL.Query().Get("p")); err == nil {
			views = append(views, gosolid.ViewRequest{Name: "peek", Path: path})
		}
		return views
	})
	log.Fatal(http.ListenAndServe(*addr, app))
}
`;

const guard = (name: string): string => `import { useBeforeLeave } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
export default function GuardPage() {
  const [locked, setLocked] = createSignal(true);
  useBeforeLeave((event) => { if (locked()) event.preventDefault(); }, { view: "peek" });
  return <><h1>${name}</h1><button type="button" onClick={() => setLocked(false)}>Unlock</button></>;
}
`;

const files = {
  // The peek comes before the page, so it is there when the page looks it up.
  "src/routes/layout.tsx": `import { href } from "@lunarhue/gosolid";
import { createQueryViewHistory, Link, RouterView, useRouter } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  const peek = createQueryViewHistory(useRouter().history, "p");
  return (
    <>
      <aside><RouterView name="peek" history={peek} /></aside>
      <button type="button" onClick={() => void peek.close()}>Close peek</button>
      <Link to="/inside" view="peek">Peek inside</Link>
      <nav>
        <Link id="home" to="/">home</Link>
        <Link id="about" to="/about">about</Link>
        <Link id="slashed" to="/about/">slashed</Link>
        <Link id="item" to="/items/[id]" params={{ id: "1" }}>item</Link>
        <Link id="cafe" to="/café">café</Link>
        <Link id="tag" to="/tags/[tag]" params={{ tag: "café" }}>tag</Link>
      </nav>
      <p id="text">{href("/about")}</p>
      <main>{props.children}</main>
    </>
  );
}
`,
  "src/routes/page.tsx": "export default () => <h1>home</h1>;\n",
  "src/routes/about/page.tsx": "export default () => <h1>about</h1>;\n",
  "src/routes/items/[id]/page.tsx": "export default () => <h1>item</h1>;\n",
  "src/routes/café/page.tsx": "export default () => <h1>café</h1>;\n",
  "src/routes/tags/[tag]/page.tsx": "export default () => <h1>tag</h1>;\n",
  "src/routes/inside/page.tsx": guard("inside"),
  "src/routes/outside/page.tsx": guard("outside"),
};

const links = (page: Page): Promise<Record<string, string | null>> =>
  page.locator("nav a").evaluateAll((found) => Object.fromEntries(found.map((a) => [a.id, a.getAttribute("href")])));

const current = (page: Page): Promise<string[]> => page.locator('nav a[aria-current="page"]').evaluateAll((found) => found.map((a) => a.id));

const hydrated = (page: Page): Promise<void> => page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });

let binary = "";
let work = "";

test.beforeAll(() => {
  test.setTimeout(120_000);
  work = mkdtempSync(join(EXAMPLE, ".e2e-dev-links-"));
  writeFileSync(join(work, "main.go"), main);
  binary = join(work, process.platform === "win32" ? "server.exe" : "server");
  execFileSync("go", ["build", "-tags", "gosolid_dev", "-o", binary, `./${basename(work)}`], { cwd: EXAMPLE, stdio: "pipe" });
});

test.afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

for (const { policy, slash } of [
  { policy: "redirect", slash: "" },
  { policy: "always", slash: "/" },
]) {
  test.describe(`the ${policy} policy`, () => {
    let app: DevApp | undefined;
    const url = (path: string): string => `${app?.vite ?? ""}${path}`;

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = await startDevApp(files, { binary, env: { TRAILING_SLASH: policy } });
    });

    test.afterAll(async () => {
      await app?.stop();
    });

    const expected = {
      home: "/",
      about: `/about${slash}`,
      slashed: `/about${slash}`,
      item: `/items/1${slash}`,
      cafe: `/café${slash}`,
      tag: `/tags/caf%C3%A9${slash}`,
    };
    const pages = [
      { path: "/", active: ["home"] },
      { path: `/about${slash}`, active: ["about", "slashed"] },
      { path: `/items/1${slash}`, active: ["item"] },
      { path: `/caf%C3%A9${slash}`, active: ["cafe"] },
      { path: `/tags/caf%C3%A9${slash}`, active: ["tag"] },
    ];

    test("the server's HTML has every link's canonical href and marks the active one", async ({ browser }) => {
      test.setTimeout(60_000);
      const context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();
      for (const { path, active } of pages) {
        await page.goto(url(path));
        expect([path, await links(page), await current(page)]).toEqual([path, expected, active]);
        await expect(page.locator("#text")).toHaveText(expected.about);
      }
      await context.close();
    });

    test("hydration and clicks keep them", async ({ page }) => {
      test.setTimeout(60_000);
      for (const { path, active } of pages) {
        await page.goto(url(path));
        await hydrated(page);
        expect([path, await links(page), await current(page)]).toEqual([path, expected, active]);
      }
      await page.locator("#cafe").click();
      await expect(page.locator("main h1")).toHaveText("café");
      await expect(page).toHaveURL(url(`/caf%C3%A9${slash}`));
      await expect.poll(() => current(page)).toEqual(["cafe"]);
    });

    for (const [where, path] of [
      ["inside", `/?p=/inside${slash}`],
      ["outside", `/outside${slash}?p=/about${slash}`],
    ] as const) {
      test(`a page ${where} a named view guards it without a warning`, async ({ page }) => {
        test.setTimeout(60_000);
        const problems: string[] = [];
        page.on("pageerror", (error) => problems.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "warning" || message.type() === "error") problems.push(message.text());
        });
        await page.goto(url(path));
        await hydrated(page);
        await page.getByRole("button", { name: "Close peek" }).click();
        await expect(page.locator("aside h1")).toHaveText(where === "inside" ? "inside" : "about");
        await page.getByRole("button", { name: "Unlock" }).click();
        await page.getByRole("button", { name: "Close peek" }).click();
        await expect(page.locator("aside h1")).toHaveCount(0);
        if (where === "inside") {
          await page.getByRole("link", { name: "Peek inside" }).click();
          await expect(page.locator("aside h1")).toHaveText("inside");
        }
        expect(problems.filter((line) => !line.includes("favicon.ico"))).toEqual([]);
      });
    }
  });
}
