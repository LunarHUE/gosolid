// Server-rendered Intl output against the browser's own. The spec builds an
// app that formats the same cases in QuickJS and in Chromium, with a config
// that has non-canonical tags, a region that needs its script, two scripts of
// one language, and a default locale that isn't listed first.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");
const INTL = join(import.meta.dirname, "..", "..", "packages", "intl");

const files: Readonly<Record<string, string>> = {
  "main.go": `package main

import (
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

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	// An engine takes seconds to load this many locales, so there is one, and the first render may wait for it.
	limits := quickjs.Limits{MemoryLimitBytes: 256 << 20, HeapRecycleWatermarkBytes: 192 << 20, RenderTimeout: 30 * time.Second}
	app, err := gosolid.New(gosolid.WithDist(dist), gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{PoolSize: 1, Limits: limits})))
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
  plugins: [
    gosolid({
      intl: {
        locales: ["en", "de", "zh-TW", "en-gb", "de-CH-u-nu-latn", "sr", "sr-Latn"],
        defaultLocale: "de",
        timeZones: false,
        extras: ["ListFormat", "RelativeTimeFormat", "DisplayNames"],
      },
    }),
    solid({ ssr: true }),
  ],
});
`,
  "src/cases.ts": `const march = new Date(Date.UTC(2024, 2, 5, 12));
const september = new Date(Date.UTC(2026, 8, 12, 12));
const numeric = { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" } as const;
const long = { notation: "compact", compactDisplay: "long" } as const;

export const cases = (): Record<string, string> => ({
  "zh-TW date": new Intl.DateTimeFormat("zh-TW", { dateStyle: "full", timeZone: "UTC" }).format(march),
  "zh-TW compact": new Intl.NumberFormat("zh-TW", { notation: "compact" }).format(123456),
  "zh-TW plural": new Intl.PluralRules("zh-TW").select(1),
  "zh-TW locale": new Intl.NumberFormat("zh-TW").resolvedOptions().locale,
  "en-GB date": new Intl.DateTimeFormat("en-GB", numeric).format(march),
  "en-gb date": new Intl.DateTimeFormat("en-gb", numeric).format(march),
  "en-GB dollars": new Intl.NumberFormat("en-GB", { style: "currency", currency: "USD" }).format(1234.5),
  "de-CH number": new Intl.NumberFormat("de-CH").format(1234567.89),
  "de-CH-u-nu-latn number": new Intl.NumberFormat("de-CH-u-nu-latn").format(1234567.89),
  "default date": new Intl.DateTimeFormat(undefined, { timeZone: "UTC" }).format(march),
  "default number": new Intl.NumberFormat().format(1234.5),
  "default list": new Intl.ListFormat().format(["a", "b"]),
  "default relative time": new Intl.RelativeTimeFormat().format(2, "day"),
  "default region name": new Intl.DisplayNames(undefined, { type: "region" }).of("US") ?? "",
  ...Object.fromEntries(
    ["sr", "sr-RS", "sr-Cyrl", "sr-Cyrl-RS", "sr-Latn"].flatMap((tag) => [
      [tag + " month", new Intl.DateTimeFormat(tag, { month: "long", timeZone: "UTC" }).format(september)],
      [tag + " compact", new Intl.NumberFormat(tag, long).format(2000000)],
    ]),
  ),
});
`,
  "src/routes/page.tsx": `import { cases } from "../cases";
if (typeof window !== "undefined") Object.assign(window, { cases });
export default () => <pre>{JSON.stringify(cases())}</pre>;
`,
};

test.describe("Intl in QuickJS", () => {
  // The browser's default locale, to match the app's defaultLocale.
  test.use({ locale: "de-DE" });
  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-intl-"));
    cpSync(join(EXAMPLE, "package.json"), join(app, "package.json"));
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    // The example doesn't depend on gosolid-intl.
    mkdirSync(join(app, "node_modules", "@lunarhue"), { recursive: true });
    symlinkSync(INTL, join(app, "node_modules", "@lunarhue", "gosolid-intl"), "junction");
    execFileSync(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: app, stdio: "pipe" });
    const binary = join(app, "bin", process.platform === "win32" ? "server.exe" : "server");
    execFileSync("go", ["build", "-o", binary, `./${basename(app)}`], { cwd: EXAMPLE, stdio: "pipe" });
    server = await startBinary(binary, await freePort(), "/");
  });

  test.afterAll(async () => {
    await server?.stop();
    if (app !== "") rmSync(app, { recursive: true, force: true });
  });

  test("formats what the browser does", async ({ page, request }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const url = server?.url ?? "";
    const html = await (await request.get(url)).text();
    await page.goto(url);
    await hydrated(page);
    const browser = await page.evaluate("window.cases()");

    // Guards against a browser build without the locale data.
    expect(browser).toMatchObject({ "zh-TW compact": "12萬", "en-GB date": "05/03/2024", "sr-RS month": "септембар", "default list": "a und b" });
    const text = await page.evaluate((source) => new DOMParser().parseFromString(source, "text/html").querySelector("pre")?.textContent, html);
    expect(JSON.parse(text ?? "")).toEqual(browser);
    expect(errors).toEqual([]);
  });
});
