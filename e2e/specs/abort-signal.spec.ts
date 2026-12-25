// AbortSignal in QuickJS against the browser's own: every probe page renders
// on the server and again after a client navigation, and both must agree.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { freePort, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

/** Shows what `body` pushes to `log` before it returns. */
const syncPage = (body: string): string => `const probe = () => {
  const log = [];
  ${body}
  return log.join(" ");
};
export default () => <p id="out">{probe()}</p>;
`;
/** Shows what `body` passes to `resolve`, with or without a `<Loading>` around it. */
const asyncPage = (body: string, loading = true): string => `import { createMemo, Loading } from "solid-js";
export default () => {
  const value = createMemo(() => new Promise((resolve) => { ${body} }));
  return ${loading ? '<Loading fallback={<p id="fallback">loading</p>}><p id="out">{value()}</p></Loading>' : '<p id="out">{value()}</p>'};
};
`;
const TIMED = "AbortSignal.any([AbortSignal.timeout(20), new AbortController().signal])";

const probes: Readonly<Record<string, { readonly page: string; readonly want: string }>> = {
  "any-loading": { page: asyncPage(`${TIMED}.addEventListener("abort", () => resolve("aborted"));`), want: "aborted" },
  "any-bare": { page: asyncPage(`${TIMED}.addEventListener("abort", () => resolve("aborted"));`, false), want: "aborted" },
  "any-nested": { page: asyncPage(`AbortSignal.any([AbortSignal.any([${TIMED}])]).onabort = () => resolve("aborted");`), want: "aborted" },
  "composite-aborted": {
    page: syncPage(`const ac = new AbortController();
  const any = AbortSignal.any([ac.signal]);
  ac.signal.addEventListener("abort", () => log.push("inside=" + any.aborted));
  ac.abort();
  log.push("after=" + any.aborted);`),
    want: "inside=true after=true",
  },
  "nested-order": {
    page: syncPage(`const ac = new AbortController();
  const a = AbortSignal.any([ac.signal]);
  const b = AbortSignal.any([a]);
  b.onabort = () => log.push("b");
  a.onabort = () => log.push("a");
  ac.signal.onabort = () => log.push("source", a.aborted, b.aborted);
  ac.abort();`),
    want: "source true true a b",
  },
  "signal-listener": {
    page: syncPage(`const ac = new AbortController();
  const target = new EventTarget();
  ac.signal.addEventListener("abort", () => target.dispatchEvent(new Event("flush")));
  target.addEventListener("flush", () => log.push("flush"), { signal: ac.signal });
  target.addEventListener("flush", () => log.push("kept"));
  ac.abort();`),
    want: "kept",
  },
  "composite-signal-listener": {
    page: syncPage(`const ac = new AbortController();
  const any = AbortSignal.any([ac.signal]);
  const target = new EventTarget();
  any.addEventListener("abort", () => { log.push("any"); target.dispatchEvent(new Event("flush")); });
  ac.signal.addEventListener("abort", () => { log.push("source"); target.dispatchEvent(new Event("flush")); });
  target.addEventListener("flush", () => log.push("flush"), { signal: any });
  ac.abort();`),
    want: "source flush any",
  },
};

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
export default defineConfig({ plugins: [gosolid(), solid({ ssr: true })] });
`,
  "src/routes/layout.tsx": `export default (props) => <main>{props.children}</main>;
`,
  "src/routes/page.tsx": `import { Link } from "@lunarhue/gosolid/router";
export default () => <nav>${Object.keys(probes)
    .map((name) => `<Link to="/${name}">${name}</Link>`)
    .join(" ")}</nav>;
`,
  ...Object.fromEntries(Object.entries(probes).map(([name, probe]) => [`src/routes/${name}/page.tsx`, probe.page])),
};

test.describe("AbortSignal on the server and in the browser", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-abort-signal-"));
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

  for (const [name, { want }] of Object.entries(probes)) {
    test(name, async ({ page, request }) => {
      const url = server?.url ?? "";
      const response = await request.get(`${url}/${name}`);
      const html = await response.text();
      expect(response.status()).toBe(200);
      expect(html).toMatch(new RegExp(`<p[^>]* id="?out"?[^>]*>${want}</p>`));
      expect(html).toContain("</html>");

      await page.goto(url);
      await page.getByRole("link", { name, exact: true }).click();
      await expect(page).toHaveURL(`${url}/${name}`);
      await expect(page.locator("#out")).toHaveText(want);
    });
  }
});
