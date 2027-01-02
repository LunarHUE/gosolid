// What a production page renders from `useLocation()` after a cold load. The
// server never gets the `#hash` or the entry's history state, so the browser
// has to bring them into the HTML once it has hydrated. The spec builds an app
// of its own.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");
/** How long the late page's loader takes. The deferred client entry hydrates once the stream has ended, so after it. */
const LATE_MS = 700;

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

type none struct{}

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})))
	if err != nil {
		log.Fatal(err)
	}
	app.Handle("late.get", gosolid.NewLoader(func(ctx context.Context, _ none) (string, error) {
		select {
		case <-time.After(${LATE_MS} * time.Millisecond):
			return "late", nil
		case <-ctx.Done():
			return "", ctx.Err()
		}
	}))
	log.Fatal(http.ListenAndServe(*addr, app))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/probe.tsx": `import { createEffect, createMemo, createSignal, Show } from "solid-js";
import { useLocation, useNavigate } from "@lunarhue/gosolid/router";
export function Probe() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = () => JSON.stringify(location().state ?? null);
  const memo = createMemo(() => state());
  const [clicked, setClicked] = createSignal("");
  createEffect(state, (now) => void (window.seen ??= []).push(now));
  return (
    <>
      <p id="text">{state()}</p>
      <p id="memo">{memo()}</p>
      <p id="attribute" data-state={state()}>attribute</p>
      <Show when={location().state} fallback={<p id="show">none</p>}><p id="show">some</p></Show>
      <p id="hash">{location().hash || "none"}</p>
      <button id="go" onClick={() => void navigate(".", { search: { s: "1" }, state: { from: "button" } })}>go</button>
      <button id="read" onClick={() => setClicked(state())}>read</button>
      <p id="clicked">{clicked()}</p>
    </>
  );
}
`,
  "src/routes/layout.tsx": `export default (props) => <main>{props.children}</main>;
`,
  "src/routes/page.tsx": `import { Probe } from "../probe";
export default () => <Probe />;
`,
  // The Loading boundary's HTML streams in late, and reads a location the page looked up.
  "src/routes/late/page.tsx": `import { Loading } from "solid-js";
import { call, defineRoute } from "@lunarhue/gosolid";
import { useLocation } from "@lunarhue/gosolid/router";
import { Probe } from "../../probe";
export const route = defineRoute({ data: { late: call("late.get", {}) } });
export default (props) => {
  const location = useLocation();
  return (
    <>
      <Probe />
      <Loading fallback={<p id="fallback">loading</p>}>
        <p id="late">{props.data.late.data()} {JSON.stringify(location().state ?? null)} {location().hash || "none"}</p>
      </Loading>
    </>
  );
};
`,
  // The server renders the panel, and the browser needs its chunk to hydrate it.
  "src/late-panel.tsx": `import { createEffect, createSignal } from "solid-js";
import { useLocation } from "@lunarhue/gosolid/router";
export default function LatePanel() {
  const location = useLocation();
  const [count, setCount] = createSignal(0);
  const text = () => JSON.stringify(location().state ?? null) + " " + (location().hash || "none");
  createEffect(text, (now) => void (window.panelSeen ??= []).push(now));
  return <button id="panel" data-location={text()} onClick={() => setCount((n) => n + 1)}>{text()} {count()}</button>;
}
`,
  "src/routes/lazy/page.tsx": `import { lazy, Loading } from "solid-js";
import { Probe } from "../../probe";
const LatePanel = lazy(() => import("../../late-panel"));
export default () => (
  <>
    <Probe />
    <Loading fallback={<p id="fallback">loading</p>}><LatePanel /></Loading>
  </>
);
`,
};

const FROM_BUTTON = '{"from":"button"}';

/** A promise to hold a request on, and the function that lets it go. */
function gate(): { readonly held: Promise<void>; readonly release: () => void } {
  let open: (() => void) | undefined;
  const held = new Promise<void>((resolve) => (open = resolve));
  return { held, release: () => open?.() };
}

async function shows(page: Page, state: string, hash: string): Promise<void> {
  await expect(page.locator("#text")).toHaveText(state);
  await expect(page.locator("#memo")).toHaveText(state);
  await expect(page.locator("#attribute")).toHaveAttribute("data-state", state);
  await expect(page.locator("#show")).toHaveText(state === "null" ? "none" : "some");
  await expect(page.locator("#hash")).toHaveText(hash);
}

test.describe("useLocation() after a cold load in a production build", () => {
  test.describe.configure({ mode: "default" });

  let app = "";
  let server: StartedServer | undefined;
  const url = (path: string): string => `${server?.url ?? ""}${path}`;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-location-"));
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

  test("a reload renders the entry's history state", async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/_data") problems.push(request.url());
    });
    await page.goto(url("/"));
    await hydrated(page);
    await shows(page, "null", "none");
    await page.locator("#go").click();
    await shows(page, FROM_BUTTON, "none");
    problems.length = 0;

    const response = await page.reload();
    expect(await response?.text()).toMatch(/<p [^>]*id="text">null</);
    await hydrated(page);
    await shows(page, FROM_BUTTON, "none");
    await page.locator("#read").click();
    await expect(page.locator("#clicked")).toHaveText(FROM_BUTTON);
    expect(problems).toEqual([]);

    // The page keeps following the history.
    await page.goBack();
    await shows(page, "null", "none");
    await page.goForward();
    await shows(page, FROM_BUTTON, "none");
  });

  test("a cold load renders the URL's hash", async ({ page }) => {
    await page.goto(url("/#h"));
    await hydrated(page);
    await shows(page, "null", "#h");
  });

  test("a cold load without either runs effects once", async ({ page }) => {
    await page.goto(url("/"));
    await hydrated(page);
    await page.waitForTimeout(200);
    expect(await page.evaluate(() => Reflect.get(window, "seen") as unknown)).toEqual(["null"]);
  });

  test("a boundary whose HTML streams in late renders them too", async ({ page }) => {
    await page.goto(url("/late"));
    await expect(page.locator("#late")).toHaveText("late null none");
    await page.evaluate(() => history.replaceState({ __idx: 0, usr: { from: "button" } }, "", "/late#h"));

    await page.reload({ waitUntil: "commit" });
    await expect(page.locator("#fallback")).toBeVisible();
    await expect(page.locator("#late")).toHaveText(`late ${FROM_BUTTON} #h`);
    await shows(page, FROM_BUTTON, "#h");
    await expect(page.locator("#late")).toHaveCount(1);
  });

  test("a lazy() boundary that hydrates after the page around it renders them too", async ({ page }) => {
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" || message.type() === "warning") problems.push(message.text());
    });
    await page.goto(url("/lazy"));
    await hydrated(page);
    await page.evaluate(() => history.replaceState({ __idx: 0, usr: { from: "button" } }, "", "/lazy#h"));

    const { held, release } = gate();
    let requests = 0;
    await page.route("**/late-panel-*.js", async (route) => {
      requests += 1;
      await held;
      await route.continue();
    });
    const panel = page.locator("#panel");
    const panelSeen = (): Promise<unknown> => page.evaluate(() => Reflect.get(window, "panelSeen") as unknown);

    // The held chunk is preloaded, so it holds the load event back too.
    await page.reload({ waitUntil: "commit" });
    await shows(page, FROM_BUTTON, "#h");
    await expect.poll(() => requests).toBeGreaterThan(0);
    // The page around it has the browser's location, and the panel is still the server's HTML.
    await expect(panel).toHaveText("null none 0");
    await expect(panel).toHaveAttribute("data-location", "null none");
    expect(await panelSeen()).toBeUndefined();
    const served = await panel.elementHandle();

    release();
    await expect(panel).toHaveText(`${FROM_BUTTON} #h 0`);
    await expect(panel).toHaveAttribute("data-location", `${FROM_BUTTON} #h`);
    await shows(page, FROM_BUTTON, "#h");
    await expect(panel).toHaveCount(1);
    await expect(page.locator("#fallback")).toHaveCount(0);
    // Hydration kept the server's element, and it works.
    expect(await served?.evaluate((element) => element.isConnected)).toBe(true);
    await panel.click();
    await expect(panel).toHaveText(`${FROM_BUTTON} #h 1`);
    // It hydrates with the server's location, then takes the browser's, each once.
    expect(await panelSeen()).toEqual(["null none", `${FROM_BUTTON} #h`]);
    expect(problems).toEqual([]);
  });
});
