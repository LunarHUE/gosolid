// A route whose loaders finish far apart, in a production build: a
// navigation, `revalidate()` and `retry()` show each key as it arrives, keep
// what they have, and end with the last loader. The spec builds an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page, type Request } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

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
	"sync/atomic"
	"time"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type none struct{}

// counted answers after wait with name and how many times it ran.
func counted(name string, wait time.Duration) func(context.Context, none) (string, error) {
	var runs atomic.Int64
	return func(ctx context.Context, _ none) (string, error) {
		n := runs.Add(1)
		select {
		case <-time.After(wait):
			return fmt.Sprintf("%s %d", name, n), nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}
}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("layout.slow", gosolid.NewLoader(counted("layout", time.Second)))
	app.Handle("page.slow", gosolid.NewLoader(counted("slow", time.Second)))
	app.Handle("page.fast", gosolid.NewLoader(counted("fast", 0)))
	app.Handle("page.moved", gosolid.NewLoader(func(context.Context, none) (string, error) {
		time.Sleep(200 * time.Millisecond)
		return "", gosolid.Redirect("/")
	}))
	var flaky atomic.Int64
	app.Handle("page.flaky", gosolid.NewLoader(func(context.Context, none) (string, error) {
		if flaky.Add(1) == 1 {
			return "", errors.New("down")
		}
		return "flaky up", nil
	}))
	log.Fatal(http.ListenAndServe(*addr, app))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `import { Link, useNavigation, useRevalidator } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  const navigation = useNavigation();
  const { revalidate } = useRevalidator();
  const reload = async (event) => {
    const button = event.currentTarget;
    await revalidate();
    button.dataset.done = document.querySelector("#log").textContent;
  };
  return (
    <>
      <nav id="state">{navigation.state()}</nav>
      <Link to="/timed">Timed</Link>
      <Link to="/timed/sibling" id="sibling" preload={false}>Sibling</Link>
      <Link to="/moved" id="moved" preload={false}>Moved</Link>
      <button type="button" id="revalidate" onClick={reload}>Revalidate</button>
      <main id="log">{props.children}</main>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default function HomePage() {
  return <p>home</p>;
}
`,
  "src/routes/timed/layout.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { name: call("layout.slow", {}) } });
export default (props) => <>{props.data.name.data() ?? "-"}|{props.children}</>;
`,
  "src/routes/timed/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute, optional } from "@lunarhue/gosolid";
export const route = defineRoute({
  data: { slow: call("page.slow", {}), fast: call("page.fast", {}), flaky: optional(call("page.flaky", {})) },
});
export default function TimedPage(props) {
  return (
    <>
      <Loading fallback="fallback">{props.data.slow.data() ?? "-"}</Loading>|{props.data.fast.data() ?? "-"}|{props.data.flaky.data() ?? props.data.flaky.status()}
      <button type="button" id="retry" onClick={() => props.data.flaky.retry()} />
    </>
  );
}
`,
  "src/routes/timed/sibling/page.tsx": `export default function SiblingPage() {
  return <p>sibling</p>;
}
`,
  "src/routes/moved/page.tsx": `import { call, defineRoute } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { fast: call("page.fast", {}), moved: call("page.moved", {}) } });
export default function MovedPage(props) {
  return <p>moved {props.data.fast.data()}</p>;
}
`,
};

/** Holds back every script the page asks for from now on. */
async function delayChunks(page: Page): Promise<void> {
  await page.route("**/*.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 800));
    await route.continue();
  });
}

/** Clicks `selector` and records each distinct "state: page text" until the page reads `last`. */
async function record(page: Page, selector: string, last: string): Promise<readonly string[]> {
  return page.evaluate(
    async (input) => {
      // It runs in the browser, so it can't move out of the callback.
      // oxlint-disable-next-line unicorn/consistent-function-scoping
      const read = (): string => `${document.querySelector("#state")?.textContent}: ${document.querySelector("#log")?.textContent?.trim()}`;
      const seen = [read()];
      const button = document.querySelector<HTMLElement>(input.selector);
      return new Promise<readonly string[]>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`stuck: ${seen.join(" > ")}`)), 10_000);
        new MutationObserver((_, observer) => {
          const now = read();
          if (seen.at(-1) !== now) seen.push(now);
          if (now !== input.last) return;
          clearTimeout(timer);
          observer.disconnect();
          resolve(seen);
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
        button?.click();
      });
    },
    { selector, last },
  );
}

test.describe("loaders that finish at different times in a production build", () => {
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-loader-timing-"));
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

  test("navigation, retry() and revalidate() wait for the last loader and never blank a value", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(server?.url ?? "");
    await hydrated(page);

    // The page shows its first keys while the navigation is still loading.
    const moved = await record(page, "a", "idle: layout 1|slow 1|fast 1|error");
    expect(moved).toContain("loading: -|-|fast 1|error");
    expect(moved.slice(0, -1).filter((text) => text.startsWith("idle"))).toEqual(["idle: home"]);

    const loaded = /^idle: layout \d\|slow \d\|fast \d\|/;
    const retried = await record(page, "#retry", "idle: layout 2|slow 2|fast 2|flaky up");
    expect(retried.filter((text) => !loaded.test(text))).toEqual([]);
    expect(retried).toContain("idle: layout 1|slow 1|fast 2|flaky up");

    const last = "layout 3|slow 3|fast 3|flaky up";
    const revalidated = await record(page, "#revalidate", `idle: ${last}`);
    expect(revalidated.filter((text) => !loaded.test(text))).toEqual([]);
    expect(revalidated).toContain("idle: layout 2|slow 2|fast 3|flaky up");
    // What the page read when `await revalidate()` returned.
    await expect(page.locator("#revalidate")).toHaveAttribute("data-done", last);
    expect(errors).toEqual([]);
  });

  test("revalidate() during a navigation shows the new page with data loaded after the call", async ({ page }) => {
    await page.goto(server?.url ?? "");
    await hydrated(page);
    const requests: Request[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/_data")) requests.push(request);
    });
    await page.evaluate(() => document.querySelector<HTMLElement>("a")?.click());
    await expect.poll(() => requests.length).toBe(1);
    // The second call overtakes the first, and both wait for its data.
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("#revalidate");
      button?.click();
      button?.click();
    });
    await expect(page.locator("#revalidate")).toHaveAttribute("data-done", /^layout \d+\|slow \d+\|fast \d+\|flaky up$/);
    await expect(page.locator("#state")).toHaveText("idle");
    expect(requests).toHaveLength(3);
    const done = await page.locator("#revalidate").getAttribute("data-done");
    await expect(page.locator("#log")).toHaveText(done ?? "");
    // Every value is the last request's. The loaders count their runs, but a
    // cancelled load may have started only some, so the counts can differ.
    const body = (await (await requests.at(-1)?.response())?.text()) ?? "";
    for (const value of done?.split("|") ?? []) expect(body).toContain(`"data":"${value}"`);
  });

  test("a shared layout keeps its data while the next page's chunk loads", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/_data") requests.push(new URL(request.url()).search);
    });
    await page.goto(`${server?.url ?? ""}/timed`);
    await hydrated(page);
    const name = /layout \d+/.exec((await page.locator("#log").textContent()) ?? "")?.[0] ?? "no layout";
    await delayChunks(page);
    const seen = await record(page, "#sibling", `idle: ${name}|sibling`);
    expect(seen.filter((text) => !text.includes(`${name}|`))).toEqual([]);
    expect(requests).toEqual(["?path=%2Ftimed%2Fsibling&skip=1"]);
  });

  test("a redirect after another loader's data is followed while the chunk loads", async ({ page }) => {
    await page.goto(`${server?.url ?? ""}/timed`);
    await hydrated(page);
    await delayChunks(page);
    const seen = await record(page, "#moved", "idle: home");
    expect(seen.filter((text) => text.includes("moved"))).toEqual([]);
    expect(new URL(page.url()).pathname).toBe("/");
  });
});
