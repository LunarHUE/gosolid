// Images and public/ files under the Vite dev server, loaded cold: what Go
// renders has to point at files that load, on Vite's port and Go's, with and
// without `base: "/_client/"`. The Go server has redirect, rewrite and route
// rules of its own, which come before public/ files as in production.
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
		gosolid.WithRewrite("/llms.txt", "/docs/index.txt"),
		gosolid.WithRewrite("/home", "/"),
		gosolid.WithRedirect("/moved.txt", "/plain.txt", http.StatusFound),
	)
	if err != nil {
		log.Fatal(err)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/owned.txt", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("from Go")) })
	mux.Handle("/", app)
	log.Fatal(http.ListenAndServe(*addr, mux))
}
`;

const svg = (size: number): string => `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><desc>${"x".repeat(size)}</desc></svg>\n`;
// A 1x1 PNG, with bytes after its end to pass Vite's inline limit.
const png = (padding: number): Uint8Array =>
  Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"), Buffer.alloc(padding)]);

const images = ["big-png", "small-png", "big-svg", "small-svg", "spaced", "elsewhere", "from-public", "public-assets", "url-query", "lazy"];

const files = {
  "src/assets/big.png": png(12_000),
  "src/assets/small.png": png(0),
  "src/assets/big.svg": svg(5_500),
  "src/assets/small.svg": svg(10),
  "src/assets/with space.png": png(6_000),
  "images/else.png": png(7_000),
  "widgets/lazy.png": png(8_000),
  "widgets/Lazy.tsx": `import lazy from "./lazy.png";\nexport default () => <img id="lazy" src={lazy} />;\n`,
  "src/app.css": "h1 { color: rgb(255, 0, 0); }\n",
  "src/routes/layout.tsx": `import type { JSX } from "@solidjs/web";
import { Link } from "@lunarhue/gosolid/router";
import "../app.css";
export default (props: { children: JSX.Element }) => <><nav><Link to="/other">other</Link></nav>{props.children}</>;
`,
  "src/routes/page.tsx": `import { createSignal, lazy, Loading } from "solid-js";
import bigPng from "../assets/big.png";
import smallPng from "../assets/small.png";
import bigSvg from "../assets/big.svg";
import smallSvg from "../assets/small.svg";
import spaced from "../assets/with space.png";
import elsewhere from "../../images/else.png";
import fromPublic from "/imported.svg";
import publicAssets from "/assets/hidden.svg";
import urlQuery from "../assets/big.svg?url";
const Lazy = lazy(() => import("../../widgets/Lazy"));
export default function Page() {
  const [n, setN] = createSignal(0);
  return (
    <section>
      <h1>Home</h1>
      <button onClick={() => setN(n() + 1)}>clicks {n()}</button>
      <img id="big-png" src={bigPng} />
      <img id="small-png" src={smallPng} />
      <img id="big-svg" src={bigSvg} />
      <img id="small-svg" src={smallSvg} />
      <img id="spaced" src={spaced} />
      <img id="elsewhere" src={elsewhere} />
      <img id="from-public" src={fromPublic} />
      <img id="public-assets" src={publicAssets} />
      <img id="url-query" src={urlQuery} />
      <img id="public-url" src="/plain.svg" />
      <Loading><Lazy /></Loading>
    </section>
  );
}
`,
  "src/routes/other/page.tsx": `import big from "../../assets/big.png";\nexport default () => <h1>Other <img src={big} /></h1>;\n`,
  "src/routes/broken/page.tsx": `export default function Page() { throw new Error("render broke"); }\n`,
  "src/routes/about/page.tsx": "export default () => <h1>About page</h1>;\n",
  "src/routes/[slug]/page.tsx": "export default () => <h1>Slug page</h1>;\n",
  "public/plain.svg": svg(20),
  "public/imported.svg": svg(6_000),
  "public/assets/hidden.svg": svg(6_100),
  "public/img/nested.svg": svg(30),
  "public/my file.txt": "spaced\n",
  "public/plain.txt": "plain\n",
  "public/moved.txt": "not this\n",
  "public/owned.txt": "not this\n",
  "public/docs/index.txt": "docs\n",
  "public/LICENSE": "license\n",
  "public/about": "hidden by the route\n",
  "public/index.html": "not this\n",
  "public/.secret": "dotfile\n",
  "public/plain.txt.gz": "compressed sibling\n",
  "public/only.gz": "archive\n",
};

let binary = "";
let work = "";

test.beforeAll(() => {
  test.setTimeout(120_000);
  work = mkdtempSync(join(EXAMPLE, ".e2e-dev-assets-"));
  writeFileSync(join(work, "main.go"), main);
  binary = join(work, process.platform === "win32" ? "server.exe" : "server");
  execFileSync("go", ["build", "-tags", "gosolid_dev", "-o", binary, `./${basename(work)}`], { cwd: EXAMPLE, stdio: "pipe" });
});

test.afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const srcs = (page: Page): Promise<Record<string, string | null>> =>
  page.locator("img[id]").evaluateAll((found) => Object.fromEntries(found.map((img) => [img.id, img.getAttribute("src")])));

for (const base of [undefined, "/_client/"]) {
  test.describe(base === undefined ? "without a base" : `with base ${base}`, () => {
    let app: DevApp | undefined;

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      app = await startDevApp(files, { binary, ...(base === undefined ? {} : { vite: `base: ${JSON.stringify(base)}` }) });
    });

    test.afterAll(async () => {
      await app?.stop();
    });

    for (const front of ["vite", "go"] as const) {
      test(`loads imported images and hydrates from the ${front} port`, async ({ page }) => {
        test.setTimeout(60_000);
        const problems: string[] = [];
        page.on("pageerror", (error) => problems.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "warning" || message.type() === "error") problems.push(message.text());
        });
        page.on("response", (response) => {
          if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
        });
        const url = app?.[front] ?? "";
        const html = await (await page.request.get(`${url}/`)).text();
        await page.goto(`${url}/`);
        await page.locator("html[data-hydrated=true]").waitFor({ state: "attached", timeout: 20_000 });
        await expect(page.locator("h1")).toHaveCSS("color", "rgb(255, 0, 0)");
        await page.getByRole("button").click();
        await expect(page.getByRole("button")).toHaveText("clicks 1");
        for (const id of [...images, "public-url"]) {
          await expect.poll(() => page.locator(`#${id}`).evaluate((img: HTMLImageElement) => img.naturalWidth), { message: id }).toBeGreaterThan(0);
        }
        const found = await srcs(page);
        expect(Object.keys(found).toSorted()).toEqual([...images, "public-url"].toSorted());
        const prefix = base ?? "/";
        expect(found).toMatchObject({
          "big-png": `${prefix}src/assets/big.png`,
          "small-png": `${prefix}src/assets/small.png`,
          spaced: `${prefix}src/assets/with%20space.png`,
          elsewhere: `${prefix}images/else.png`,
          "from-public": `${prefix}imported.svg`,
        });
        expect(html).toContain(`src="${prefix}src/assets/big.png"`);
        // Rendered by the browser, the page has the same URLs.
        await page.getByRole("link", { name: "other" }).click();
        await expect(page.getByRole("heading", { name: "Other" })).toBeVisible();
        await page.goBack();
        await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
        await expect.poll(() => srcs(page)).toEqual(found);
        expect(problems.filter((line) => !line.includes("favicon.ico"))).toEqual([]);
      });

      test(`serves public/ files by production's rules from the ${front} port`, async ({ request }) => {
        test.setTimeout(60_000);
        const get = (path: string, headers: Record<string, string> = {}) => request.get(`${app?.[front] ?? ""}${path}`, { maxRedirects: 0, headers });
        for (const [path, type, body] of [
          ["/plain.svg", "image/svg+xml", svg(20)],
          ["/plain.svg?v=2&url", "image/svg+xml", svg(20)],
          ["/img/nested.svg", "image/svg+xml", svg(30)],
          ["/my%20file.txt", "text/plain", "spaced\n"],
          ["/docs/index.txt", "text/plain", "docs\n"],
          ["/llms.txt", "text/plain", "docs\n"],
          ["/LICENSE", undefined, "license\n"],
          ["/only.gz", undefined, "archive\n"],
        ] as const) {
          for (const headers of [{}, { "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", accept: "text/html" }]) {
            const response = await get(path, headers);
            expect([path, response.status(), await response.text()]).toEqual([path, 200, body]);
            if (type !== undefined) expect(response.headers()["content-type"]).toContain(type);
          }
        }
        const head = await request.head(`${app?.[front] ?? ""}/llms.txt`);
        expect([head.status(), await head.text()]).toEqual([200, ""]);

        // Rules, the app's own handlers and routes without params win over a file.
        const moved = await get("/moved.txt");
        expect([moved.status(), moved.headers()["location"]]).toEqual([302, "/plain.txt"]);
        expect(await (await get("/owned.txt")).text()).toBe("from Go");
        expect(await (await get("/about")).text()).toContain("About page");
        expect(await (await get("/home")).text()).toContain("Home");
        for (const path of ["/index.html", "/.secret", "/plain.txt.gz", "/LICENSE-2"]) {
          expect([path, await (await get(path)).text()]).toEqual([path, expect.stringContaining("Slug page")]);
        }
        // Not a file, and no route matches.
        expect((await get("/img/gone.svg")).status()).toBe(404);
        expect((await request.post(`${app?.[front] ?? ""}/plain.svg`)).status()).not.toBe(200);
      });

      test(`shows a failed render from the ${front} port`, async ({ page }) => {
        await page.goto(`${app?.[front] ?? ""}/broken`);
        await expect(page.locator("vite-error-overlay")).toContainText("render broke");
      });
    }

    test("serves a public/ file added while the server runs", async ({ request }) => {
      writeFileSync(join(app?.dir ?? "", "public", "late.txt"), "late\n");
      await expect.poll(async () => (await request.get(`${app?.vite ?? ""}/late.txt`)).text()).toBe("late\n");
    });
  });
}
