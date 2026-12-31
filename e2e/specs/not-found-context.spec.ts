// not-found.tsx with middleware of its own, in a production build. The page
// reads that middleware's value unguarded, as its generated types allow, both
// at a path nothing matches and when a route's loader returns ErrNotFound. The
// spec builds and type-checks an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, markWindow, hasMark, startBinary, type StartedServer } from "../support.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const EXAMPLE = join(ROOT, "examples", "tailwind");

const itemPage = (route: string): string => `import { call, defineRoute, optional, param } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
export const route = defineRoute({ data: {
  item: call("item.get", { id: param("id") }),
  note: optional(call("note.get", { id: param("id") })),
} });
export default function ItemPage(props: PageProps) {
  return <p>${route} {props.data.item.data()?.name} {props.data.note.error() ? "no note" : "note"}</p>;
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
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type rule struct{}

type flags struct {
	Beta bool \`json:"beta"\`
}

type named struct {
	Name string \`json:"name"\`
}

type input struct {
	ID string \`json:"id"\`
}

func find(_ context.Context, in input) (named, error) {
	if in.ID == "missing" || in.ID == "gone" {
		return named{}, gosolid.ErrNotFound
	}
	return named{Name: in.ID}, nil
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Use("flags", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ rule) (flags, flags, error) {
		if r.URL.Query().Has("deny") {
			return flags{}, flags{}, gosolid.Redirect("/")
		}
		// A cookie reaches /_data too, unlike a query no loader reads.
		if deny, err := r.Cookie("deny"); err == nil {
			if deny.Value == "redirect" {
				return flags{}, flags{}, gosolid.Redirect("/")
			}
			return flags{}, flags{}, gosolid.Status(403)
		}
		return flags{Beta: true}, flags{Beta: true}, nil
	}))
	app.Use("tenant", gosolid.NewMiddleware(func(_ context.Context, r *http.Request, _ rule) (named, named, error) {
		n := named{Name: r.PathValue("id")}
		return n, n, nil
	}))
	app.Handle("item.get", gosolid.NewLoader(find))
	app.Handle("note.get", gosolid.NewLoader(func(_ context.Context, _ input) (named, error) {
		return named{}, gosolid.ErrNotFound
	}))
	app.Handle("item.slow", gosolid.NewLoader(func(ctx context.Context, in input) (named, error) {
		time.Sleep(300 * time.Millisecond)
		return find(ctx, in)
	}))
	app.ResolveViews(func(r *http.Request) []gosolid.ViewRequest {
		views := []gosolid.ViewRequest{{Name: gosolid.DefaultView, Path: r.URL.EscapedPath()}}
		if path, err := gosolid.ValidatePath(r.URL.Query().Get("p")); err == nil {
			none := ""
			views = append(views, gosolid.ViewRequest{Name: "drawer", Path: path, Search: &none})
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
  "src/routes/layout.tsx": `import { createQueryViewHistory, Link, RouterView, useRouter } from "@lunarhue/gosolid/router";
import type { LayoutProps } from "./$types";
export default function RootLayout(props: LayoutProps) {
  const history = useRouter().history;
  if (history === undefined) throw new Error("no history");
  const drawer = createQueryViewHistory(history, "p");
  return (
    <>
      <main>{props.children}</main>
      <aside><RouterView name="drawer" history={drawer} /></aside>
      <nav>
        <Link to="/machines/[id]" params={{ id: "ok" }}>ok</Link>
        <Link to="/machines/[id]" params={{ id: "missing" }}>missing</Link>
        <Link to="/late/[id]" params={{ id: "missing" }}>late</Link>
        <Link to="/orgs/[id]" params={{ id: "missing" }}>org</Link>
        {/* No route, so <Link> has no type for it. */}
        <button type="button" onClick={() => void history.push("/does-not-exist")}>unmatched</button>
      </nav>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default function HomePage() {
  return <p>home</p>;
}
`,
  "src/routes/machines/[id]/page.tsx": itemPage("machine"),
  "src/routes/orgs/[id]/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
import type { LayoutProps } from "./$types";
export const route = defineRoute({ meta: { tenant: {} } });
export default function OrgLayout(props: LayoutProps) {
  return <><h1>org {props.context.tenant.name}</h1>{props.children}</>;
}
`,
  "src/routes/orgs/[id]/page.tsx": itemPage("org"),
  "src/routes/late/[id]/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute, param } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
export const route = defineRoute({ data: { item: call("item.slow", { id: param("id") }) } });
export default function LatePage(props: PageProps) {
  return <Loading fallback={<p>loading</p>}><p>late {props.data.item.data()?.name}</p></Loading>;
}
`,
  "src/routes/unguarded/[id]/error.tsx": `export default (props: { readonly error: unknown }) => <p id="crash">ERR {String(props.error)}</p>;
`,
  "src/routes/unguarded/[id]/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute, param } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
export const route = defineRoute({ data: { item: call("item.slow", { id: param("id") }) } });
export default function UnguardedPage(props: PageProps) {
  return <Loading fallback={<p id="loading">loading</p>}><p id="value">late {props.data.item.data()!.name}</p></Loading>;
}
`,
  "src/routes/held/layout.tsx": `import type { LayoutProps } from "./$types";
export default function OuterLayout(props: LayoutProps) {
  return <><h1>outer</h1>{props.children}</>;
}
`,
  "src/routes/held/[id]/layout.tsx": `import { Loading } from "solid-js";
import { call, defineRoute, param } from "@lunarhue/gosolid";
import type { LayoutProps } from "./$types";
export const route = defineRoute({ data: { item: call("item.slow", { id: param("id") }) } });
export default function HeldLayout(props: LayoutProps) {
  return <Loading fallback={<p id="loading">loading</p>}><h2>{props.data.item.data()!.name}</h2>{props.children}</Loading>;
}
`,
  "src/routes/held/[id]/page.tsx": `export default function HeldPage() {
  return <p>page</p>;
}
`,
  "src/routes/not-found.tsx": `import { defineRoute } from "@lunarhue/gosolid";
import type { NotFoundProps } from "./$types";
export const route = defineRoute({ meta: { flags: {} } });
export default function NotFoundPage(props: NotFoundProps) {
  const beta: boolean = props.context.flags.beta;
  return <p>custom 404 beta={String(beta)}</p>;
}
`,
};

const MISSING = "custom 404 beta=true";

/** What `page` throws, and asks `/_data` for, from now on. */
const watch = (page: Page): { readonly errors: string[]; readonly data: string[] } => {
  const errors: string[] = [];
  const data: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/_data") data.push(url.searchParams.get("path") ?? "");
  });
  return { errors, data };
};

test.describe("not-found.tsx with its own middleware in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-not-found-context-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json", compilerOptions: { rootDirs: ["src/routes", ".gosolid/types"] }, include: ["src", ".gosolid/*.d.ts"] }));
    for (const [file, text] of Object.entries({ ...files, "dist/.gitkeep": "" })) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    execFileSync("go", ["run", "github.com/lunarhue/gosolid/go/cmd/gosolid", "gen"], { cwd: app, stdio: "pipe" });
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    // The unguarded read type-checks, so it has to work.
    execFileSync(join(ROOT, "node_modules", ".bin", "tsc"), ["-p", "tsconfig.json"], { cwd: app, stdio: "pipe" });
    const binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
    execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
    server = await startBinary(binary, await freePort(), "/");
  });

  test.afterAll(async () => {
    await server?.stop();
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  for (const [path, main, drawer] of [
    ["/does-not-exist", MISSING, ""],
    ["/machines/missing", MISSING, ""],
    ["/orgs/missing", `org missing${MISSING}`, ""],
    // Two views find nothing: each layout keeps its own tenant.
    ["/orgs/missing?p=/orgs/gone", `org missing${MISSING}`, `org gone${MISSING}`],
  ] as const) {
    test(`${path} is a 404 page on a cold load`, async ({ page }) => {
      const { errors, data } = watch(page);
      const response = await page.goto(`${server?.url ?? ""}${path}`);
      expect(response?.status()).toBe(404);
      expect(response?.headers()["content-type"]).toContain("text/html");
      expect(await response?.text()).toContain("custom 404 beta=");
      await hydrated(page);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("main")).toHaveText(main);
      await expect(page.locator("aside")).toHaveText(drawer);
      expect(data).toEqual([]);
      expect(errors).toEqual([]);
    });
  }

  test("a drawer that finds nothing leaves the page and its status alone", async ({ page }) => {
    const { errors } = watch(page);
    const response = await page.goto(`${server?.url ?? ""}/machines/ok?p=/orgs/missing`);
    expect(response?.status()).toBe(200);
    await hydrated(page);
    // The page's optional key finds nothing too, and stays on its read.
    await expect(page.locator("main")).toHaveText("machine ok no note");
    await expect(page.locator("aside")).toHaveText(`org missing${MISSING}`);
    expect(errors).toEqual([]);
  });

  test("a loader that finds nothing after the shell", async ({ page }) => {
    const { errors, data } = watch(page);
    const response = await page.goto(`${server?.url ?? ""}/late/missing`);
    expect(response?.status()).toBe(200);
    await hydrated(page);
    await expect(page.locator("main")).toHaveText(MISSING);
    expect(data).toEqual([]);
    expect(errors).toEqual([]);
  });

  test("the middleware's redirect wins over the 404 page", async ({ page }) => {
    const { errors } = watch(page);
    for (const path of ["/does-not-exist?deny", "/machines/missing?deny"]) {
      const response = await page.request.get(`${server?.url ?? ""}${path}`, { maxRedirects: 0 });
      expect(response.status()).toBe(302);
      expect(response.headers()["location"]).toBe("/");
    }
    expect((await page.goto(`${server?.url ?? ""}/late/missing?deny`))?.status()).toBe(200);
    // Too late for a 302. The browser asks again without the query no loader reads.
    await expect(page.locator("main")).toHaveText(MISSING);
    expect(errors).toEqual([]);
  });

  for (const [deny, final] of [
    ["redirect", "home"],
    ["status", "The server answered 403."],
  ] as const) {
    test(`keeps the fallback until /_data answers with the middleware's ${deny}`, async ({ page, context }) => {
      const { errors, data } = watch(page);
      const url = server?.url ?? "";
      await context.addCookies([{ name: "deny", value: deny, url }]);
      // Every text <main> had, from the first script on.
      await page.addInitScript(() => {
        const seen: string[] = [];
        Object.assign(window, { seenMain: seen });
        new MutationObserver(() => {
          const text = document.querySelector("main")?.textContent;
          if (text !== undefined && text !== seen.at(-1)) seen.push(text);
        }).observe(document, { childList: true, subtree: true, characterData: true });
      });
      const release: (() => void)[] = [];
      const held = new Promise<void>((resolve) => release.push(resolve));
      await page.route(/\/_data\?/, async (route) => {
        await held;
        await route.continue();
      });
      const asked = page.waitForRequest(/\/_data\?/);
      expect((await page.goto(`${url}/unguarded/missing`))?.status()).toBe(200);
      await hydrated(page);
      await asked;
      await page.waitForTimeout(400);
      const main = page.locator("main");
      expect(await main.innerHTML()).toContain('id="loading"');
      await expect(main).toHaveText("loading");
      release.forEach((done) => done());
      await expect(main).toHaveText(final);
      await expect(page).toHaveURL(deny === "redirect" ? `${url}/` : `${url}/unguarded/missing`);
      const seen = await page.evaluate(() => ("seenMain" in window && Array.isArray(window.seenMain) ? window.seenMain.map(String) : []));
      expect(seen.filter((text) => text !== "" && text !== "loading" && text !== final)).toEqual([]);
      expect(data).toEqual(["/unguarded/missing", ...(deny === "redirect" ? ["/"] : [])]);
      expect(errors).toEqual([]);
    });
  }

  for (const [name, answer] of [
    ["a 503 that isn't a stream", { status: 503, contentType: "text/plain", body: "down" }],
    ["a bare 403 frame", { status: 200, contentType: "application/x-ndjson", body: '{"type":"status","status":403}\n' }],
  ] as const) {
    test(`shows ${name} in place of a layout still waiting for data`, async ({ page, context }) => {
      const { errors } = watch(page);
      const url = server?.url ?? "";
      const code = name.includes("503") ? "503" : "403";
      await context.addCookies([{ name: "deny", value: "status", url }]);
      const release: (() => void)[] = [];
      const held = new Promise<void>((resolve) => release.push(resolve));
      await page.route(/\/_data\?/, async (route) => {
        await held;
        await route.fulfill(answer);
      });
      const asked = page.waitForRequest(/\/_data\?/);
      await page.goto(`${url}/held/missing`);
      await hydrated(page);
      await asked;
      const main = page.locator("main");
      await expect(main).toHaveText("outerloading");
      release.forEach((done) => done());
      await expect(main).toHaveText(`outerThe server answered ${code}.`);
      await expect(page).toHaveTitle(code);
      // The view goes on: the next links work.
      await page.unroute(/\/_data\?/);
      await page.locator("nav").getByText("ok", { exact: true }).click();
      await expect(main).toHaveText("machine ok no note");
      expect(errors).toEqual([]);
    });
  }

  test("SPA navigations show the page, and later links work", async ({ page }) => {
    const { errors } = watch(page);
    await page.goto(`${server?.url ?? ""}/machines/ok`);
    await hydrated(page);
    await markWindow(page);
    const main = page.locator("main");
    for (const [link, text] of [
      ["missing", MISSING],
      ["ok", "machine ok no note"],
      ["org", `org missing${MISSING}`],
      ["late", MISSING],
      ["unmatched", MISSING],
      ["ok", "machine ok no note"],
    ] as const) {
      await page.locator("nav").getByText(link, { exact: true }).click();
      await expect(main).toHaveText(text);
    }
    expect(await hasMark(page)).toBe(true);
    expect(errors).toEqual([]);
  });
});
