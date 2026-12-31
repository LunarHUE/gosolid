// Loaders that answer after the shell, in a production build: what the HTML
// shows with scripts off, while the client entry is on its way, and once the
// page has hydrated. The spec builds an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

// Reads "name|status|error" of a key, wrapped in optional() or not.
const latePage = (id: string, wrap: "" | "optional"): string => `import { Loading, Show } from "solid-js";
import { call, defineRoute, optional } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: ${wrap}(call("item.get", { id: "${id}" })) } });
export default function LatePage(props) {
  return (
    <main>
      <h1>shell</h1>
      <Loading fallback={<p id="loading">loading</p>}>
        <Show when={props.data.item.error()} fallback={<p id="value">{props.data.item.data()?.name ?? "nothing"}|{props.data.item.status()}</p>}>
          <p id="error">{props.data.item.error()?.message}|{props.data.item.status()}</p>
        </Show>
      </Loading>
    </main>
  );
}
`;

const LOADING = '<Loading fallback={<>please <p id="loading">wait</p></>}>';

// What surrounds the boundary. The last one is a component's element.
const shapes: Readonly<Record<string, readonly [string, string]>> = {
  only: ["<main>", "</main>"],
  beside: ["<main><h1>head</h1>", "<footer>foot</footer></main>"],
  fragment: ["<><h1>head</h1>", "<footer>foot</footer></>"],
  bare: ["<>", "</>"],
  dynamic: ['<Dynamic component="main"><h1>head</h1>', "<footer>foot</footer></Dynamic>"],
  component: ["<Box><h1>head</h1>", "<footer>foot</footer></Box>"],
};

// Under each shape: a page that is only a <Loading> and goes with it when its
// loader fails, one that reads through a memo made outside the <Loading>, and
// a page inside the layout's own <Loading>, which outlives the failure.
const boundaryFiles = Object.fromEntries(
  Object.entries(shapes).flatMap(([shape, [before, after]]) => {
    const route = `import { createMemo, Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("item.get", { id: "broken" }) } });
`;
    const layout = (children: string): string => `import { Loading } from "solid-js";
import { Dynamic } from "@solidjs/web";
const Box = (props) => <section>{props.children}</section>;
export default (props) => ${before}${children}${after};
`;
    const failure = `export default (props) => <p id="failure">{props.error.message}</p>;
`;
    return [
      [`src/routes/page-${shape}/layout.tsx`, layout("{props.children}")],
      [`src/routes/page-${shape}/error.tsx`, failure],
      [`src/routes/page-${shape}/direct/page.tsx`, `${route}export default (props) => ${LOADING}<p id="value">{props.data.item.data()?.name ?? "nothing"}</p></Loading>;
`],
      [`src/routes/page-${shape}/memo/page.tsx`, `${route}export default (props) => {
  const name = createMemo(() => props.data.item.data()?.name);
  return ${LOADING}<p id="value">{name() ?? "nothing"}</p></Loading>;
};
`],
      [`src/routes/layout-${shape}/layout.tsx`, layout(`${LOADING}{props.children}</Loading>`)],
      [`src/routes/layout-${shape}/error.tsx`, failure],
      [`src/routes/layout-${shape}/page.tsx`, `${route}export default (props) => <p id="value">{props.data.item.data()?.name ?? "nothing"}</p>;
`],
      [`src/routes/layout-${shape}/unguarded/page.tsx`, `${route}export default (props) => <p id="value">{props.data.item.data().name}</p>;
`],
    ];
  }),
);

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"errors"
	"flag"
	"log"
	"net/http"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type item struct {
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
	app.Handle("item.get", gosolid.NewLoader(func(_ context.Context, in input) (item, error) {
		time.Sleep(300 * time.Millisecond)
		switch in.ID {
		case "slow":
			time.Sleep(900 * time.Millisecond)
		case "broken":
			return item{}, errors.New("db password is hunter2")
		case "missing":
			return item{}, gosolid.ErrNotFound
		}
		return item{Name: in.ID}, nil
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
export default (props) => (
  <>
    <nav><Link to="/bare">bare</Link><Link to="/head">head</Link></nav>
    {props.children}
  </>
);
`,
  "src/routes/error.tsx": `export default (props) => <p id="failure">{props.error.message}</p>;
`,
  "src/routes/not-found.tsx": `export default () => <p id="failure">not found</p>;
`,
  "src/routes/page.tsx": `export default () => <p>home</p>;
`,
  "src/routes/bare/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("item.get", { id: "bare" }) } });
export default (props) => (
  <main>
    <p id="value">{props.data.item.data()?.name}</p>
    <p id="status">{props.data.item.status()}</p>
    <p id="guard">{props.data.item.status() === "success" ? props.data.item.data()?.name : "spinner"}</p>
  </main>
);
`,
  "src/routes/ok/page.tsx": latePage("ok", ""),
  "src/routes/head/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ head: { title: "Acme", titleTemplate: "%s | Acme", meta: [{ name: "author", content: "Acme" }] } });
export default (props) => <>{props.children}</>;
`,
  // The head reads two keys, one through an adapter that keeps its first value. The third is slower, and only the page reads it.
  "src/routes/head/page.tsx": `import { createMemo, Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
const kept = (read) => {
  let value;
  return { data: () => (value ??= { label: \`About \${read.data()?.name}\` }) };
};
const memo = (read) => ({ data: createMemo(() => read.data()) });
export const route = defineRoute({
  data: { item: call("item.get", { id: "late" }, memo), about: call("item.get", { id: "about" }, kept), slow: call("item.get", { id: "slow" }) },
  head: ({ data }) => ({
    title: data.item.data()?.name ?? "Fallback",
    meta: [{ name: "robots", content: "noindex" }, { name: "description", content: data.about.data().label }],
    links: [{ rel: "canonical", href: \`https://acme.test/\${data.item.data()?.name}\` }],
  }),
});
export default (props) => (
  <main>
    <Loading fallback={<p id="loading">loading</p>}><p id="value">{props.data.item.data()?.name}|{props.data.about.data().label}</p></Loading>
    <Loading fallback={<p id="loading-slow">loading</p>}><p id="slow">{props.data.slow.data()?.name}</p></Loading>
  </main>
);
`,
  "src/routes/head/broken/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: call("item.get", { id: "missing" }) }, head: ({ data }) => ({ title: data.item.data()?.name ?? "Fallback" }) });
export default (props) => <Loading fallback={<p id="loading">loading</p>}><p id="value">{props.data.item.data()?.name}</p></Loading>;
`,
  // The body handles the failure and the head doesn't.
  "src/routes/head/optional/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute, optional } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { item: optional(call("item.get", { id: "broken" })) }, head: ({ data }) => ({ title: data.item.data().name }) });
export default (props) => <Loading fallback={<p id="loading">loading</p>}><p id="value">{props.data.item.data()?.name ?? "unavailable"}</p></Loading>;
`,
  "src/routes/head/throws/page.tsx": `import { defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ head: () => { throw new Error("head is broken"); } });
export default () => <p id="value">page</p>;
`,
  "src/routes/broken/page.tsx": latePage("broken", ""),
  "src/routes/missing/page.tsx": latePage("missing", ""),
  ...boundaryFiles,
  "src/routes/optional/page.tsx": latePage("broken", "optional"),
};

/**
 * Every id that was on the page at some point, recorded from its first script
 * on, "blank" if a frame showed neither the fallback nor the failure, and
 * "nothing" if one showed content without its value.
 */
async function recordIds(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const seen = new Set<string>();
    Object.assign(window, { seenIds: seen });
    const note = (): void => document.querySelectorAll("p[id]").forEach((element) => seen.add(element.id));
    new MutationObserver(note).observe(document, { childList: true, subtree: true });
    const frame = (): void => {
      if (seen.has("loading") && document.querySelector("#loading, #failure, #error") === null) seen.add("blank");
      if (document.querySelector("#value")?.textContent.includes("nothing") === true) seen.add("nothing");
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  return () => page.evaluate(() => ("seenIds" in window && window.seenIds instanceof Set ? [...window.seenIds].map(String) : []));
}

/** Collects what should not happen on a cold load: a page error, a hydration warning or a request to `/_data`. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (["warning", "error"].includes(message.type())) problems.push(message.text());
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/_data") problems.push(request.url());
  });
  return problems;
}

/** Checks the tags of `/head`. */
const checkHead = async (page: Page): Promise<void> => {
  await expect(page).toHaveTitle("late | Acme");
  await expect(page.locator('meta[name="author"]')).toHaveAttribute("content", "Acme");
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", "About about");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://acme.test/late");
};

test.describe("loaders that answer after the shell in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;
  const at = (path: string): string => `${server?.url ?? ""}${path}`;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-late-loaders-"));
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

  test("status() says success beside a value outside <Loading>, as after a navigation", async ({ page }) => {
    const problems = watch(page);
    const check = async (): Promise<void> => {
      await expect(page.locator("#value")).toHaveText("bare");
      await expect(page.locator("#status")).toHaveText("success");
      await expect(page.locator("#guard")).toHaveText("bare");
    };
    const response = await page.goto(at("/bare"));
    expect(await response?.text()).toMatch(/id="?status"?[^>]*>success</);
    await hydrated(page);
    await check();
    expect(problems).toEqual([]);

    await page.goto(at("/"));
    await hydrated(page);
    await page.getByRole("link", { name: "bare" }).click();
    await check();
  });

  test("status() says success beside a value inside <Loading>", async ({ page }) => {
    const problems = watch(page);
    await page.goto(at("/ok"));
    await hydrated(page);
    await expect(page.locator("#value")).toHaveText("ok|success");
    expect(problems).toEqual([]);
  });

  for (const [path, message] of [
    ["/broken", "gosolid[GS601]: loader_failed"],
    ["/missing", "not found"],
    ...Object.keys(shapes).flatMap((shape) =>
      [`/page-${shape}/direct`, `/page-${shape}/memo`, `/layout-${shape}`, `/layout-${shape}/unguarded`].map((route) => [route, "gosolid[GS601]: loader_failed"] as const),
    ),
  ] as const) {
    test(`${path} keeps its fallback until the failure's page takes over`, async ({ page }) => {
      const problems = watch(page);
      const ids = await recordIds(page);
      const release: (() => void)[] = [];
      const held = new Promise<void>((resolve) => release.push(resolve));
      await page.route(/\/_client\/.*\.js/, async (route) => {
        await held;
        await route.continue();
      });
      const response = await page.goto(at(path), { waitUntil: "commit" });
      expect(response?.status()).toBe(200);
      // The whole response is in, and no script of ours has run.
      const html = (await response?.text()) ?? "";
      expect(html).toContain("late:");
      expect(html).not.toContain("nothing");
      expect(html).not.toContain("hunter2");
      await expect(page.locator("#loading")).toBeVisible();
      release.forEach((done) => done());
      await expect(page.locator("#failure")).toHaveText(message);
      await hydrated(page);
      await expect(page.locator("body")).not.toContainText(/please|wait|nothing/);
      await expect(page.locator("p[id]")).toHaveCount(1);
      // A boundary the failure outlives renders its content once on the way,
      // in the same task. No frame shows it.
      expect((await ids()).filter((id) => id !== "value")).toEqual(["loading", "failure"]);
      expect(problems).toEqual([]);

      // The page is live: the failure leaves with a navigation.
      await page.getByRole("link", { name: "bare" }).click();
      await expect(page.locator("#guard")).toHaveText("bare");
      await expect(page.locator("#failure")).toHaveCount(0);
      await expect(page.locator("body")).not.toContainText(/please|wait/);
    });
  }

  test("an optional key's failure is in the HTML and stays through hydration", async ({ page }) => {
    const problems = watch(page);
    const ids = await recordIds(page);
    await page.goto(at("/optional"));
    await hydrated(page);
    await expect(page.locator("#error")).toHaveText("gosolid[GS601]: loader_failed|error");
    expect(await ids()).toEqual(["loading", "error"]);
    expect(problems).toEqual([]);
  });

  test("a head that reads late loaders is whole in the shell, and through hydration", async ({ page }) => {
    const problems = watch(page);
    await page.addInitScript(() => {
      const titles: string[] = [];
      Object.assign(window, { seenTitles: titles });
      new MutationObserver(() => {
        if (document.title !== "" && document.title !== titles.at(-1)) titles.push(document.title);
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto(at("/head"), { waitUntil: "commit" });
    // The shell is out with the head's values while the slowest loader runs.
    await expect(page.locator("#loading-slow")).toBeVisible();
    await expect(page.locator("#value")).toHaveText("late|About about");
    await checkHead(page);
    await hydrated(page);
    await expect(page.locator("#slow")).toHaveText("slow");
    await expect(page.locator("#value")).toHaveText("late|About about");
    await checkHead(page);
    await expect(page.locator("title")).toHaveCount(1);
    expect(await page.evaluate(() => ("seenTitles" in window ? window.seenTitles : undefined))).toEqual(["late | Acme"]);
    expect(problems).toEqual([]);

    await page.goto(at("/"));
    await hydrated(page);
    await page.getByRole("link", { name: "head" }).click();
    await expect(page.locator("#value")).toHaveText("late|About about");
    await checkHead(page);
  });

  test("a head that reads late loaders is whole with scripts off", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(at("/head"));
    await checkHead(page);
    await expect(page.locator("#value")).toHaveText("late|About about");
    await context.close();
  });

  test("a loader the head reads sets the page's status when it fails", async ({ page }) => {
    const response = await page.goto(at("/head/broken"));
    expect(response?.status()).toBe(404);
    await expect(page.locator("#failure")).toHaveText("not found");
  });

  test("a head that throws once its optional loader fails leaves the page up without its tags", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    const response = await page.goto(at("/head/optional"));
    expect(response?.status()).toBe(200);
    await expect(page.locator("#value")).toHaveText("unavailable");
    await expect(page.locator("title")).toHaveCount(0);
    await expect(page.locator('meta[name="author"]')).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("hunter2");
    await context.close();
    await expect.poll(() => server?.output()).toContain("a route's head threw");
  });

  test("a head that throws without waiting for data still answers 500", async ({ request }) => {
    expect((await request.get(at("/head/throws"))).status()).toBe(500);
  });

  test("a failed page keeps its fallback with scripts off", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(at("/broken"));
    await expect(page.locator("#loading")).toBeVisible();
    await expect(page.locator("#value")).toHaveCount(0);
    await context.close();
  });
});
