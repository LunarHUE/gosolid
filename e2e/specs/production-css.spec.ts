// What a production build styles on a cold load, with and without scripts, and
// after a navigation. The spec builds an app of its own, once with a
// stylesheet per chunk and once with `build.cssCodeSplit: false`.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const RED = "rgb(255, 0, 0)";
const GREEN = "rgb(0, 128, 0)";

// Every page imports tokens.css, which has no script beside it, before the button.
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
	log.Fatal(http.ListenAndServe(*addr, app))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({
  build: { cssCodeSplit: process.env.CSS_CODE_SPLIT !== "false" },
  plugins: [gosolid(), solid({ ssr: true })],
});
`,
  "src/icon.svg": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><!-- ${"x".repeat(6000)} --></svg>`,
  "src/document.module.css": ".body { background: rgb(1, 2, 3) }",
  "src/shell.tsx": `import icon from "./icon.svg?url";
import styles from "./document.module.css";
export const Icon = () => <link rel="icon" href={icon} />;
export const Body = (props) => <body class={styles.body}>{props.children}</body>;
`,
  "src/layout.css": ".btn { color: rgb(0, 0, 255) }",
  "src/tokens.css": ".btn { color: rgb(9, 9, 9) }",
  "src/button.css": ".btn { color: rgb(255, 0, 0) }",
  "src/button.tsx": `import "./button.css";
export const Button = (props) => <button class="btn">{props.children}</button>;
`,
  "src/routes/layout.tsx": `import { Head, Link } from "@lunarhue/gosolid/router";
import { Body, Icon } from "../shell.tsx";
import "../layout.css";
export function Document(props) {
  return <html lang="en"><head><Head /><Icon /></head><Body>{props.children}</Body></html>;
}
export default (props) => (
  <>
    <nav><Link to="/">home</Link> <Link to="/a">a</Link> <Link to="/b">b</Link></nav>
    {props.children}
  </>
);
`,
  "src/routes/page.tsx": `export default () => <h1>home</h1>;
`,
  "src/routes/a/a.css": ".btn { color: rgb(0, 128, 0) }",
  "src/routes/a/page.tsx": `import "../../tokens.css";
import { Button } from "../../button.tsx";
import "./a.css";
export default () => <><h1>a</h1><Button>go</Button></>;
`,
  "src/routes/b/page.tsx": `import "../../tokens.css";
import { Button } from "../../button.tsx";
export default () => <><h1>b</h1><Button>go</Button></>;
`,
};

// Document's CSS module, on every page.
async function styled(page: Page): Promise<void> {
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(1, 2, 3)");
}

for (const cssCodeSplit of [true, false]) {
  test.describe(`a production build with cssCodeSplit: ${cssCodeSplit}`, () => {
    // One worker, so the app builds once.
    test.describe.configure({ mode: "serial" });

    let app = "";
    let server: StartedServer | undefined;
    const at = (path: string): string => `${server?.url ?? ""}${path}`;

    test.beforeAll(async () => {
      test.setTimeout(180_000);
      // Inside the example, so packages and the Go module resolve from it.
      app = mkdtempSync(join(EXAMPLE, ".e2e-production-css-"));
      cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
      writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
      for (const [file, text] of Object.entries(files)) {
        const path = join(app, file);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, text);
      }
      execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe", env: { ...process.env, CSS_CODE_SPLIT: String(cssCodeSplit) } });
      const binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
      execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
      server = await startBinary(binary, await freePort(), "/");
    });

    test.afterAll(async () => {
      await server?.stop();
      if (app !== "") rmSync(app, { recursive: true, force: true });
    });

    // The one stylesheet has every page's rules, so /a's reach /b too.
    const colors = { a: GREEN, b: cssCodeSplit ? RED : GREEN };

    test("styles a cold load, a reload and Document", async ({ page, request }) => {
      for (const route of ["a", "b"] as const) {
        await page.goto(at(`/${route}`));
        await hydrated(page);
        await styled(page);
        await expect(page.locator(".btn")).toHaveCSS("color", colors[route]);
        await page.reload();
        await hydrated(page);
        await expect(page.locator(".btn")).toHaveCSS("color", colors[route]);
        const hrefs = await page.locator('link[rel="stylesheet"]').evaluateAll((links) => links.map((link) => link.getAttribute("href")));
        expect(new Set(hrefs).size).toBe(hrefs.length);
      }
      const icon = await page.locator('link[rel="icon"]').getAttribute("href");
      const response = await request.get(at(icon ?? "/missing"));
      expect(response.status()).toBe(200);
      expect(response.headers()["content-type"]).toContain("image/svg+xml");
    });

    test("styles the same after a navigation", async ({ page }) => {
      await page.goto(at("/"));
      await hydrated(page);
      await styled(page);
      await page.getByRole("link", { name: "a", exact: true }).click();
      await expect(page.locator("h1")).toHaveText("a");
      await expect(page.locator(".btn")).toHaveCSS("color", GREEN);
      await styled(page);
    });

    test("styles a page with scripts off", async ({ browser }) => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();
      await page.goto(at("/a"));
      await styled(page);
      await expect(page.locator(".btn")).toHaveCSS("color", GREEN);
      await context.close();
    });
  });
}
