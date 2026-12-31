// Leave listeners in a production build: writes in a row, a listener on a
// view the layout renders after the page, and a link clicked while a prompt
// for Back is open, and navigate.back() in a drawer. The spec builds an app of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

// Two filters written in one click, with the leave listener `guard`.
const filters = (guard: string): string => `import { useBeforeLeave, useNavigate, useSearchParam } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
import * as v from "valibot";
export default function FilterPage() {
  const text = v.optional(v.string(), "");
  const [status, setStatus] = useSearchParam("status", text);
  const [owner, setOwner] = useSearchParam("owner", text);
  const [result, setResult] = createSignal("");
  const navigate = useNavigate();
  ${guard}
  const both = async (first, second) => setResult(JSON.stringify(await Promise.all([first, second])));
  const to = (extra) => navigate(".", { search: (prev) => ({ ...prev, ...extra }) });
  return (
    <>
      <button type="button" onClick={() => void both(setStatus("open"), setOwner("sam"))}>Set</button>
      <button type="button" onClick={() => void both(to({ status: "open" }), to({ owner: "sam" }))}>Navigate</button>
      <p id="filters">{status()}|{owner()}</p>
      <p id="result">{result()}</p>
    </>
  );
}
`;

// Asks in the page, with one Stay and one Leave button per open prompt.
const prompting = (name: string): string => `import { Link, useBeforeLeave } from "@lunarhue/gosolid/router";
import { createSignal, For } from "solid-js";
export default function PromptPage() {
  const [prompts, setPrompts] = createSignal([]);
  useBeforeLeave(async (event) => {
    const leave = await new Promise((resolve) => setPrompts((all) => [...all, { action: event.action, resolve }]));
    if (!leave) event.preventDefault();
  });
  return (
    <>
      <h1>${name}</h1>
      <Link to="/b">To b</Link>
      <For each={prompts()}>{(prompt) => (
        <p class={prompt.action}>
          <button type="button" onClick={() => prompt.resolve(false)}>Stay</button>
          <button type="button" onClick={() => prompt.resolve(true)}>Leave</button>
        </p>
      )}</For>
    </>
  );
}
`;

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"embed"
	"flag"
	"log"
	"net/http"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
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
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  // The page comes before the view it guards, as in the router README.
  "src/routes/layout.tsx": `import { createQueryViewHistory, Link, RouterView, useRouter } from "@lunarhue/gosolid/router";
export default function RootLayout(props) {
  const peek = createQueryViewHistory(useRouter().history, "p");
  return (
    <>
      <main>{props.children}</main>
      <aside><RouterView name="peek" history={peek} /></aside>
      <button type="button" onClick={() => void peek.close()}>Close peek</button>
      <Link to="/a" view="peek">Peek a</Link>
      <nav><Link to="/a">To a</Link> <Link to="/form">To form</Link></nav>
    </>
  );
}
`,
  "src/routes/page.tsx": `export default () => <h1>home</h1>;
`,
  "src/routes/a/page.tsx": `export default () => <h1>a</h1>;
`,
  // A drawer's pages, with a Back button of the app's own.
  "src/back.tsx": `import { useBeforeLeave, useNavigate } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
export default function Back(props) {
  const navigate = useNavigate();
  const [locked, setLocked] = createSignal(false);
  useBeforeLeave((event) => { if (locked()) event.preventDefault(); }, { when: locked });
  return (
    <>
      <h1>{props.name}</h1>
      <button type="button" onClick={() => void navigate.back()}>{navigate.canGoBack() ? "Back" : "Up"}</button>
      <button type="button" onClick={() => setLocked((on) => !on)}>{locked() ? "Unlock" : "Lock"}</button>
      <button type="button" onClick={() => void navigate("/teams/[team]/new", { params: { team: "t2" } })}>New</button>
    </>
  );
}
`,
  "src/routes/teams/[team]/page.tsx": `import Back from "../../../back";
export default (props) => <Back name={"team " + props.params.team} />;
`,
  "src/routes/teams/[team]/new/page.tsx": `import { defineRoute } from "@lunarhue/gosolid";
import Back from "../../../../back";
export const route = defineRoute({ back: ({ params }) => ({ to: "/teams/[team]", params: { team: params.team } }) });
export default (props) => <Back name={"new in " + props.params.team} />;
`,
  "src/routes/form/page.tsx": prompting("form"),
  "src/routes/b/page.tsx": prompting("b"),
  "src/routes/filters/none/page.tsx": filters(""),
  "src/routes/filters/sync/page.tsx": filters("useBeforeLeave(() => {}, { when: () => false });"),
  "src/routes/filters/async/page.tsx": filters("useBeforeLeave(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });"),
  "src/routes/guard/page.tsx": `import { useBeforeLeave } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";
export default function GuardPage() {
  const [asked, setAsked] = createSignal(0);
  const [locked, setLocked] = createSignal(true);
  useBeforeLeave((event) => {
    setAsked((n) => n + 1);
    if (locked()) event.preventDefault();
  }, { view: "peek" });
  return <><h1>guard</h1><button type="button" onClick={() => setLocked(false)}>Unlock</button><p id="asked">{asked()}</p></>;
}
`,
};

/** Checks the router's index of the entry the browser is on. */
const expectIndex = async (page: Page, idx: number): Promise<void> => {
  expect(await page.evaluate((): unknown => window.history.state)).toMatchObject({ __idx: idx });
};

/** Checks that the page, its URL and its index agree. */
const expectAt = async (page: Page, name: string, idx: number): Promise<void> => {
  await expect(page).toHaveURL(new RegExp(`/${name}$`));
  await expect(page.locator("main h1")).toHaveText(name);
  await expectIndex(page, idx);
};


/** Answers the newest prompt for a Back (`pop`) or a link (`push`). */
const answer = (page: Page, action: "pop" | "push", name: "Stay" | "Leave"): Promise<void> =>
  page.locator(`p.${action}`).last().getByRole("button", { name }).click();

test.describe("useBeforeLeave in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;
  let errors: string[] = [];

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-before-leave-"));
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

  test.beforeEach(({ page }) => {
    errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") errors.push(message.text());
    });
  });

  test.afterEach(() => {
    expect(errors).toEqual([]);
  });

  const open = async (page: Page, path: string): Promise<void> => {
    await page.goto(`${server?.url ?? ""}${path}`);
    await hydrated(page);
    await markWindow(page);
  };

  for (const kind of ["none", "sync", "async"]) {
    for (const button of ["Set", "Navigate"]) {
      test(`${button} keeps both filters written in a row, listener: ${kind}`, async ({ page }) => {
        await open(page, `/filters/${kind}?keep=1`);
        await page.getByRole("button", { name: button }).click();
        await expect(page.locator("#result")).toHaveText("[true,true]");
        await expect(page.locator("#filters")).toHaveText("open|sam");
        await expect(page).toHaveURL(/\/filters\/\w+\?keep=1&status=open&owner=sam$/);
        // A setter replaces the entry, and navigate() adds one per call.
        await expectIndex(page, button === "Set" ? 0 : 2);
      });
    }
  }

  for (const [state, path] of [
    ["open", "/guard?p=/a"],
    ["closed", "/guard"],
  ] as const) {
    test(`a page guards a view the layout renders after it, ${state} on a cold load`, async ({ page }) => {
      await open(page, path);
      if (state === "closed") await page.getByRole("link", { name: "Peek a" }).click();
      await expect(page.locator("aside h1")).toHaveText("a");
      await page.getByRole("button", { name: "Close peek" }).click();
      await expect(page.locator("#asked")).toHaveText("1");
      await expect(page.locator("aside h1")).toHaveText("a");
      await expect(page).toHaveURL(/\/guard\?p=\/a$/);

      await page.getByRole("button", { name: "Unlock" }).click();
      await page.getByRole("button", { name: "Close peek" }).click();
      await expect(page.locator("aside h1")).toHaveCount(0);
      await expect(page.locator("#asked")).toHaveText("2");
      await expect(page).toHaveURL(/\/guard$/);

      await page.getByRole("link", { name: "To a", exact: true }).click();
      await expect(page.locator("main h1")).toHaveText("a");
      expect(await hasMark(page)).toBe(true);
    });
  }

  test("navigate.back() takes a drawer to its fallback after a direct load or a reload, and Back otherwise", async ({ page }) => {
    const drawer = page.locator("aside");
    await open(page, "/a?q=1&p=/teams/t1/new");
    // On a direct load the drawer goes up to its team, unless a listener blocks it.
    await drawer.getByRole("button", { name: "Lock" }).click();
    await drawer.getByRole("button", { name: "Up" }).click();
    await expect(page).toHaveURL(/\/a\?q=1&p=\/teams\/t1\/new$/);
    await drawer.getByRole("button", { name: "Unlock" }).click();
    await drawer.getByRole("button", { name: "Up" }).click();
    await expect(drawer.locator("h1")).toHaveText("team t1");
    await expect(page).toHaveURL(/\/a\?q=1&p=\/teams\/t1$/);
    await expectIndex(page, 0);

    // After a move in the drawer it is the browser's Back, and a blocked one stays.
    await drawer.getByRole("button", { name: "New" }).click();
    await expect(drawer.locator("h1")).toHaveText("new in t2");
    await drawer.getByRole("button", { name: "Lock" }).click();
    await drawer.getByRole("button", { name: "Back" }).click();
    await page.waitForTimeout(200);
    await expect(page).toHaveURL(/p=\/teams\/t2\/new$/);
    await expectIndex(page, 1);
    await drawer.getByRole("button", { name: "Unlock" }).click();
    await drawer.getByRole("button", { name: "Back" }).click();
    await expect(drawer.locator("h1")).toHaveText("team t1");
    await expectIndex(page, 0);
    expect(await hasMark(page)).toBe(true);

    // A reload forgets the entry before.
    await drawer.getByRole("button", { name: "New" }).click();
    await expect(drawer.getByRole("button", { name: "Back" })).toBeVisible();
    await page.reload();
    await hydrated(page);
    await drawer.getByRole("button", { name: "Up" }).click();
    await expect(drawer.locator("h1")).toHaveText("team t2");
    await expect(page).toHaveURL(/\/a\?q=1&p=\/teams\/t2$/);
    await expect(page.locator("main h1")).toHaveText("a");
    await expectIndex(page, 1);
  });

  /** Goes / → /a → /form, then Back, and clicks the link to /b while the prompt for Back is open. */
  const backThenLink = async (page: Page): Promise<void> => {
    await open(page, "/");
    await page.getByRole("link", { name: "To a", exact: true }).click();
    await expect(page.locator("main h1")).toHaveText("a");
    await page.getByRole("link", { name: "To form" }).click();
    await expect(page.locator("main h1")).toHaveText("form");
    await page.evaluate(() => window.history.back());
    await expect(page.locator("p.pop")).toHaveCount(1);
    await page.getByRole("link", { name: "To b" }).click();
    await expect(page.locator("p.push")).toHaveCount(1);
  };
  for (const order of [
    ["pop", "push"],
    ["push", "pop"],
  ] as const) {
    test(`Stay on both prompts keeps the page and its URL, ${order[0]} first`, async ({ page }) => {
      await backThenLink(page);
      for (const action of order) await answer(page, action, "Stay");
      await expectAt(page, "form", 2);
      // Nothing moves later either, and Back asks again.
      await page.waitForTimeout(200);
      await expectAt(page, "form", 2);
      await page.evaluate(() => window.history.back());
      await expect(page.locator("p.pop")).toHaveCount(2);
      await answer(page, "pop", "Leave");
      await expectAt(page, "a", 1);
    });
  }

  test("a link allowed during a Back prompt lands after the page it left, and Back from there asks each time", async ({ page }) => {
    await backThenLink(page);
    await answer(page, "push", "Leave");
    await expectAt(page, "b", 3);
    for (const prompts of [1, 2]) {
      await page.evaluate(() => window.history.back());
      await expect(page.locator("p.pop")).toHaveCount(prompts);
      await answer(page, "pop", "Stay");
      await expectAt(page, "b", 3);
    }
    await page.evaluate(() => window.history.back());
    await expect(page.locator("p.pop")).toHaveCount(3);
    await answer(page, "pop", "Leave");
    await expectAt(page, "form", 2);
    expect(await hasMark(page)).toBe(true);
  });

  for (const api of ["with", "without"]) {
    test(`a refused Back to an entry whose state was dropped leaves later links working, ${api} the Navigation API`, async ({ page }) => {
      if (api === "without") await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
      // Leaves no entry before the app, as in a new tab, so a go() too far does nothing.
      await page.evaluate((url) => window.location.replace(url), `${server?.url ?? ""}/a`);
      await page.waitForURL(/\/a$/);
      await hydrated(page);
      expect(await page.evaluate(() => window.history.length)).toBe(1);
      await markWindow(page);
      await page.evaluate(() => window.history.replaceState(null, "", "#spy"));
      await page.getByRole("link", { name: "To form" }).click();
      await expect(page.locator("main h1")).toHaveText("form");

      // The page's own entry loses its state too.
      await page.evaluate(() => window.history.replaceState(null, "", window.location.href));

      for (const prompts of [1, 2]) {
        await page.evaluate(() => window.history.back());
        await expect(page.locator("p.pop")).toHaveCount(prompts);
        await answer(page, "pop", "Stay");
        await expectAt(page, "form", 1);
      }

      await page.getByRole("link", { name: "To b" }).click();
      await answer(page, "push", "Leave");
      await expectAt(page, "b", 2);
      await page.evaluate(() => window.history.back());
      await answer(page, "pop", "Leave");
      await expectAt(page, "form", 1);
      expect(await hasMark(page)).toBe(true);
    });
  }
});
