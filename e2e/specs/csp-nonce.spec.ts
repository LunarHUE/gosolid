// A production page under a Content-Security-Policy that allows scripts by
// nonce only, without 'strict-dynamic', which would hide a preload that lacks
// one. The spec builds an app of its own, whose pages share a chunk.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { freePort, hasMark, hydrated, markWindow, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
	"context"
	"embed"
	"flag"
	"log"
	"net/http"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

type none struct{}

var csp = gosolid.NewMiddleware(func(ctx context.Context, _ *http.Request, _ none) (gosolid.NoClient, gosolid.NoClient, error) {
	if nonce := gosolid.CSPNonce(ctx); nonce != "" {
		gosolid.ResponseHeader(ctx).Set("Content-Security-Policy", "script-src 'nonce-"+nonce+"'; object-src 'none'; base-uri 'none'")
	}
	return gosolid.NoClient{}, gosolid.NoClient{}, nil
})

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{})), gosolid.WithCSPNonce())
	if err != nil {
		log.Fatal(err)
	}
	app.Use("csp", csp)
	log.Fatal(http.ListenAndServe(*addr, app))
}
`,
  "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
import { defineConfig } from "vite";
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/shared.tsx": `export const Shared = (props) => <h1>{props.title}</h1>;
`,
  "src/routes/layout.tsx": `import { defineRoute } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
export const route = defineRoute({ meta: { csp: {} } });
export default (props) => (
  <>
    <Link to="/about" id="about">About</Link>
    {props.children}
  </>
);
`,
  "src/routes/page.tsx": `export default () => <h1>Home</h1>;
`,
  "src/routes/about/page.tsx": `import { Shared } from "../../shared";
export default () => <Shared title="About" />;
`,
  "src/routes/contact/page.tsx": `import { Shared } from "../../shared";
export default () => <Shared title="Contact" />;
`,
};

test.describe("a nonce-only Content-Security-Policy in a production build", () => {
  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-csp-"));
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

  test("the chunks a <Link> preloads carry the nonce", async ({ page }) => {
    await page.addInitScript(() => {
      const violations: string[] = [];
      Object.assign(window, { violations });
      document.addEventListener("securitypolicyviolation", (event) => violations.push(`${event.effectiveDirective} ${event.blockedURI}`));
    });
    const response = await page.goto(server?.url ?? "");
    const nonce = /^script-src 'nonce-([^']+)';/.exec(response?.headers()["content-security-policy"] ?? "")?.[1] ?? "";
    expect(nonce).not.toBe("");
    await hydrated(page);
    await markWindow(page);

    const preloads = page.locator('link[rel="modulepreload"]');
    const rendered = await preloads.count();
    await page.locator("#about").hover();
    // The page's own chunk and the shared one.
    await expect(preloads).toHaveCount(rendered + 2);
    await page.locator("#about").click();
    await expect(page.locator("h1")).toHaveText("About");
    expect(await hasMark(page)).toBe(true);

    // Browsers hide the attribute from scripts and keep the property.
    const nonces = await preloads.evaluateAll((links) => links.map((link) => (link instanceof HTMLLinkElement ? link.nonce : undefined)));
    expect(new Set(nonces)).toEqual(new Set([nonce]));
    expect(await page.evaluate(() => Reflect.get(window, "violations") as unknown)).toEqual([]);
  });
});
