// A drawer beside the page in a production build: Go matches its path and
// runs its middleware and loaders, and the drawer has to find what Go sent,
// however the URL spells the path. The spec builds an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

// Shows the param, the tenant its middleware gave and what its loader returned.
const tenantPage = (capability: string): string => `import { cap, defineRoute, param } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: cap("${capability}", { id: param("id") }) } });
export default function TenantPage(props) {
  return <p>{props.params.id}|{props.context.tenant.name}|{props.data.item.data()?.name}</p>;
}
`;

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"
	"net/url"
	"strconv"
	"sync/atomic"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type named struct {
	Name string \`json:"name"\`
}

type input struct {
	ID string \`json:"id"\`
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Use("tenant", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, kind string) (named, named, error) {
		switch r.PathValue("id") {
		case "denied":
			return named{}, named{}, gosolid.Status(http.StatusForbidden)
		case "moved":
			return named{}, named{}, gosolid.Redirect("/strict/b")
		}
		n := named{Name: kind + " " + r.PathValue("id")}
		return n, n, nil
	}))
	app.Handle("item.get", gosolid.NewLoader(func(_ context.Context, in input) (named, error) {
		return named{Name: "data " + in.ID}, nil
	}))
	var loads atomic.Int64
	app.Handle("item.count", gosolid.NewLoader(func(_ context.Context, in input) (named, error) {
		return named{Name: in.ID + " " + strconv.FormatInt(loads.Add(1), 10)}, nil
	}))
	// Only ?p= is a view Go knows of. The layout also has one at ?u=.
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
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `import { createMemoryHistory, createQueryViewHistory, RouterView, useRouter } from "@lunarhue/gosolid/router";
import { createSignal, Show } from "solid-js";
export default function RootLayout(props) {
  const drawer = createQueryViewHistory(useRouter().history, "p");
  const unlisted = createQueryViewHistory(useRouter().history, "u");
  const [late, setLate] = createSignal(false);
  return (
    <>
      <main>{props.children}</main>
      <aside id="drawer"><RouterView name="drawer" history={drawer} /></aside>
      <aside id="unlisted"><RouterView name="unlisted" history={unlisted} fallback={<i>waiting</i>} /></aside>
      <button type="button" onClick={() => void drawer.push("/orgs/café")}>Open café</button>
      <button type="button" onClick={() => setLate(true)}>Open late</button>
      <aside id="late"><Show when={late()}><RouterView name="late" history={createMemoryHistory(["/strict/late"])} fallback={<i>waiting</i>} /></Show></aside>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default function HomePage() {
  return <p>home</p>;
}
`,
  "src/routes/teams/[id]/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { tenant: "team" } });
export default (props) => props.children;
`,
  "src/routes/teams/[id]/page.tsx": `export default function TeamPage(props) {
  return <p>{props.params.id}|{props.context.tenant?.name ?? "no tenant"}</p>;
}
`,
  // Neither the layout nor the page guards its read of the tenant.
  "src/routes/strict/[id]/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { tenant: "strict" } });
export default (props) => <><h2>{props.context.tenant.name}</h2>{props.children}</>;
`,
  "src/routes/strict/[id]/page.tsx": `import { createSignal } from "solid-js";
export default function StrictPage(props) {
  const [count, setCount] = createSignal(0);
  return <p>{props.params.id}|{props.context.tenant.name}|<button type="button" onClick={() => setCount(count() + 1)}>{count()}</button></p>;
}
`,
  "src/routes/orgs/[id]/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ meta: { tenant: "org" } });
export default (props) => props.children;
`,
  "src/routes/orgs/[id]/page.tsx": tenantPage("item.get"),
  // Its loader counts its calls. The buttons pass the param raw and escaped.
  "src/routes/items/[id]/page.tsx": `import { cap, defineRoute, param } from "@lunarhue/gosolid";
import { useRouter } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
export const route = defineRoute({ data: { item: cap("item.count", { id: param("id") }) } });
export default function ItemPage(props) {
  const router = useRouter();
  const [done, setDone] = createSignal("");
  const reload = async (id) => {
    await router.revalidate("/items/" + id);
    setDone(props.data.item.data()?.name);
  };
  return (
    <>
      <p data-done={done()}>{props.data.item.data()?.name}</p>
      <button type="button" onClick={() => void reload(props.params.id)}>Raw</button>
      <button type="button" onClick={() => void reload(encodeURIComponent(props.params.id))}>Escaped</button>
    </>
  );
}
`,
};

const ignore = (): void => {};

/** Parse the original response separately so hydration cannot change the assertion. */
const serverText = (page: Page, html: string, id: string): Promise<string | null> =>
  page.evaluate((input) => new DOMParser().parseFromString(input.html, "text/html").getElementById(input.id)?.textContent ?? null, { html, id });

test.describe("the context and data of a drawer in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-view-context-"));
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

  /** Loads `path` cold and returns the server's HTML, and what the page logs as errors and asks `/_data` for. */
  const open = async (page: Page, path: string): Promise<{ readonly html: string; readonly errors: string[]; readonly data: string[] }> => {
    const errors: string[] = [];
    const data: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname === "/_data") data.push(url.searchParams.get("path") ?? "");
    });
    const response = await page.goto(`${server?.url ?? ""}${path}`);
    expect(response?.status()).toBe(200);
    const html = (await response?.text()) ?? "";
    await hydrated(page);
    await page.waitForLoadState("networkidle");
    return { html, errors, data };
  };

  for (const [value, id] of [
    ["b", "b"],
    ["caf%C3%A9", "café"],
    ["caf%25C3%25A9", "café"],
    ["my%20org", "my org"],
    ["my+org", "my org"],
    ["my%2520org", "my org"],
    ["my%2Borg", "my+org"],
    ["a%252Fb", "a/b"],
    ["my%252520org", "my%20org"],
  ] as const) {
    test(`?p=/orgs/${value} is ${id}'s on the server and after hydration`, async ({ page }) => {
      const want = `${id}|org ${id}|data ${id}`;
      for (const [path, main] of [
        ["/teams/a", "a|team a"],
        ["/", "home"],
      ] as const) {
        const { html, errors, data } = await open(page, `${path}?p=/orgs/${value}`);
        expect(await serverText(page, html, "drawer")).toBe(want);
        await expect(page.locator("#drawer p")).toHaveText(want);
        await expect(page.locator("main p")).toHaveText(main);
        expect(data).toEqual([]);
        expect(errors).toEqual([]);
        page.removeAllListeners();
      }
    });
  }

  for (const [segment, id] of [
    ["plain", "plain"],
    ["two%20words", "two words"],
    ["caf%C3%A9", "café"],
  ] as const) {
    test(`revalidate(path) loads ${id} again from its raw and escaped param`, async ({ page }) => {
      for (const [path, view] of [
        [`/items/${segment}`, "main"],
        [`/?p=/items/${segment}`, "#drawer"],
      ] as const) {
        const { html, errors, data } = await open(page, path);
        const shown = page.locator(`${view} p`);
        const first = Number(/ (\d+)$/.exec((await shown.textContent()) ?? "")?.[1]);
        expect(html).toContain(`${id} ${first}`);
        expect(data).toEqual([]);
        for (const [i, name] of ["Raw", "Escaped"].entries()) {
          await page.locator(view).getByRole("button", { name }).click();
          // What the page read when `await revalidate(path)` returned.
          await expect(shown).toHaveAttribute("data-done", `${id} ${first + i + 1}`);
          await expect(shown).toHaveText(`${id} ${first + i + 1}`);
        }
        expect(data).toEqual([`/items/${segment}`, `/items/${segment}`]);
        expect(errors).toEqual([]);
        page.removeAllListeners();
      }
    });
  }

  test("a drawer opened by push survives a reload", async ({ page }) => {
    const { errors, data } = await open(page, "/teams/a");
    await page.getByRole("button", { name: "Open café" }).click();
    await expect(page.locator("#drawer p")).toHaveText("café|org café|data café");
    await expect(page).toHaveURL(/\/teams\/a\?p=\/orgs\/caf%C3%A9$/);
    expect(data).toEqual(["/orgs/caf%C3%A9"]);
    await page.reload();
    await hydrated(page);
    await page.waitForLoadState("networkidle");
    await expect(page.locator("#drawer p")).toHaveText("café|org café|data café");
    expect(data).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  // The first two pages are on the view's own route and on another one, and the last has no tenant.
  for (const [path, main] of [
    ["/strict/a", "a|strict a|0"],
    ["/teams/a", "a|team a"],
    ["/", "home"],
  ] as const) {
    test(`a view Go doesn't know of waits for its own tenant beside ${path}`, async ({ page }) => {
      // Holds the answer, so the page hydrates before it.
      let release = ignore;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route("**/_data?*", async (route) => {
        await held;
        await route.continue();
      });
      const errors: string[] = [];
      const data: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
      });
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.pathname === "/_data") data.push(url.searchParams.get("path") ?? "");
      });
      const response = await page.goto(`${server?.url ?? ""}${path}?u=/strict/b`);
      expect(response?.status()).toBe(200);
      const html = (await response?.text()) ?? "";
      expect(await serverText(page, html, "unlisted")).toBe("waiting");
      await hydrated(page);
      await expect(page.locator("#unlisted")).toHaveText("waiting");
      await expect(page.locator("main p")).toHaveText(main);
      release();
      await expect(page.locator("#unlisted h2")).toHaveText("strict b");
      await expect(page.locator("#unlisted p")).toHaveText("b|strict b|0");
      await expect(page.locator("#unlisted i")).toHaveCount(0);
      // A production page doesn't log a hydration miss: its buttons stay dead.
      await page.locator("#unlisted button").click();
      await expect(page.locator("#unlisted button")).toHaveText("1");
      if (path === "/strict/a") {
        await page.locator("main button").click();
        await expect(page.locator("main button")).toHaveText("1");
      } else {
        await expect(page.locator("main p")).toHaveText(main);
      }
      expect(data).toEqual(["/strict/b"]);
      expect(errors).toEqual([]);
    });
  }

  test("a view Go doesn't know of shows the page's tenant on the page's path", async ({ page }) => {
    const { html, errors, data } = await open(page, "/strict/a?u=/strict/a");
    expect(await serverText(page, html, "unlisted")).toBe("strict aa|strict a|0");
    await page.locator("#unlisted button").click();
    await expect(page.locator("#unlisted button")).toHaveText("1");
    expect(data).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("a view Go doesn't know of ends its wait on a status, a redirect and a failure", async ({ page }) => {
    await open(page, "/strict/a?u=/strict/denied");
    await expect(page.locator("#unlisted")).toHaveText("The server answered 403.");
    await open(page, "/strict/a?u=/strict/moved");
    await expect(page.locator("#unlisted p")).toHaveText("b|strict b|0");
    await expect(page.locator("main p")).toHaveText("a|strict a|0");
    await page.route("**/_data?*", (route) => route.abort());
    const { errors } = await open(page, "/strict/a?u=/strict/b");
    await expect(page.locator("#unlisted")).toHaveText("Something went wrong.");
    await expect(page.locator("main p")).toHaveText("a|strict a|0");
    expect(errors).toEqual([]);
  });

  test("a view first mounted after hydration never shows the page's tenant", async ({ page }) => {
    const { errors } = await open(page, "/strict/a");
    let release = ignore;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/_data?*", async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole("button", { name: "Open late" }).click();
    await expect(page.locator("#late")).toHaveText("waiting");
    release();
    await expect(page.locator("#late p")).toHaveText("late|strict late|0");
    expect(errors).toEqual([]);
  });
});
