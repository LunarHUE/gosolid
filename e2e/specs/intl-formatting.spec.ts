// Server-rendered dates and numbers against the browser's own. The spec builds
// two small apps, with and without @lunarhue/gosolid-intl, and runs the first
// one under the Vite dev server too. Each page prints what a list of
// expressions gives, and the browser then evaluates the same expressions.
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Page } from "@playwright/test";
import { startDevApp, type DevApp } from "../dev-app.ts";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const REPO = join(import.meta.dirname, "..", "..");
const EXAMPLE = join(REPO, "examples", "tailwind");
const run = promisify(execFile);

const DATE = `new Date(Date.UTC(2026, 2, 5, 23, 7, 9))`;
const LOCALES = ["en-US", "de-DE"];
const dateOptions = [
  "",
  "{}",
  `{ timeZone: "UTC" }`,
  "{ hour12: false }",
  `{ year: "numeric", month: "long", day: "numeric" }`,
  `{ hour: "numeric", minute: "2-digit", second: "2-digit" }`,
];
const dates = LOCALES.flatMap((locale) =>
  ["toLocaleString", "toLocaleDateString", "toLocaleTimeString"].flatMap((method) => [
    ...dateOptions.map((options) => `${DATE}.${method}("${locale}"${options && `, ${options}`})`),
    // The styles each method takes, and the TypeError for those it doesn't.
    `${DATE}.${method}("${locale}", { dateStyle: "short" })`,
    `${DATE}.${method}("${locale}", { timeStyle: "short" })`,
  ]),
);
const invalidDates = [
  `new Date("").toLocaleDateString("en")`,
  `new Date("").toLocaleTimeString("en")`,
  `new Date("").toLocaleString("en")`,
  `new Date("").toLocaleString()`,
  `new Date("").toLocaleString("en", { timeZone: "UTC", dateStyle: "short" })`,
  `new Date(NaN).toLocaleString("en")`,
  `[new Date("")].toLocaleString()`,
];
const typedArrays = [
  `new Float64Array([1234.5, 0.25]).toLocaleString("de")`,
  `new Int32Array([1000000, 2500]).toLocaleString("de")`,
  `new Float64Array([1234.5]).toLocaleString("en", { style: "currency", currency: "USD" })`,
  `new BigInt64Array([1234567n]).toLocaleString("pl")`,
  `new Uint8Array(0).toLocaleString("de")`,
];
const YEARLESS = `month: "short", day: "numeric", timeZone: "UTC"`;
const TIME = `hour: "numeric", minute: "2-digit"`;
const ends = { crossYear: "2027, 1, 3", yearLater: "2027, 6, 1", sameYear: "2026, 8, 3" };
/** The text and the year parts of a range from July 1, 2026. */
const rangesOf = (locale: string, options: string, until: readonly string[]): string[] =>
  until.flatMap((end) => {
    const args = `(Date.UTC(2026, 6, 1), Date.UTC(${end}))`;
    const format = `new Intl.DateTimeFormat("${locale}", { ${options} })`;
    return [`${format}.formatRange${args}`, `${format}.formatRangeToParts${args}.filter((p) => p.type === "year").map((p) => p.source + p.value).join()`];
  });
const ranges = (locale: string): string[] => [
  ...[YEARLESS, `${YEARLESS}, year: "numeric"`].flatMap((options) => rangesOf(locale, options, Object.values(ends))),
  ...[
    // These gain years.
    TIME,
    `${TIME}, timeZoneName: "short"`,
    // These don't.
    `${TIME}, second: "2-digit"`,
    `${TIME}, second: "2-digit", fractionalSecondDigits: 3`,
    // Without an hour, FormatJS has another Japanese pattern than Chromium.
    ...(locale === "ja" ? [] : [`timeZoneName: "short"`]),
  ].flatMap((options) => rangesOf(locale, `${YEARLESS}, ${options}`, [ends.crossYear, ends.sameYear])),
];
// One page each, since a render that makes this many formatters is slow.
const groups: Readonly<Record<string, readonly string[]>> = {
  "dates-en": dates.filter((code) => code.includes("en-US")),
  "dates-de": dates.filter((code) => code.includes("de-DE")),
  "invalid-dates": [...invalidDates, `new Intl.DateTimeFormat("en").format(new Date(NaN))`],
  "typed-arrays": typedArrays,
  ...Object.fromEntries(["en", "de", "pl", "ja"].map((locale) => [`ranges-${locale}`, ranges(locale)])),
};

/** A page that prints a JSON list of what each expression gives, or the name of the error it throws. */
const pageOf = (expressions: readonly string[]): string => `const attempt = (fn) => { try { return fn(); } catch (e) { return e.name; } };
const values = () => JSON.stringify([
${expressions.map((code) => `  attempt(() => ${code}),`).join("\n")}
]);
export default () => <pre>{values()}</pre>;
`;

const pages = {
  "src/routes/page.tsx": `export default () => <p>ready</p>;\n`,
  ...Object.fromEntries(Object.entries(groups).map(([name, expressions]) => [`src/routes/${name}/page.tsx`, pageOf(expressions)])),
};

// FormatJS and the browser may use different spaces from different CLDR versions.
const plain = (values: readonly string[]): string[] => values.map((value) => value.replace(/[\u2009\u202f\u00a0]/g, " "));

function parse(text: string | null): string[] {
  const values: unknown = JSON.parse(text ?? "");
  if (!Array.isArray(values)) throw new Error(`not a list: ${text}`);
  return values.map(String);
}

/** What the server rendered, before and after hydration. */
async function rendered(page: Page, url: string): Promise<string[]> {
  const response = await page.goto(url);
  const html = (await response?.text()) ?? "";
  expect(response?.status(), html).toBe(200);
  const raw = await page.evaluate((source) => new DOMParser().parseFromString(source, "text/html").querySelector("pre")?.textContent ?? null, html);
  await hydrated(page);
  expect(await page.locator("pre").textContent()).toBe(raw);
  return plain(parse(raw));
}

const native = async (page: Page, expressions: readonly string[]): Promise<string[]> =>
  plain(
    parse(
      await page.evaluate<string>(
        `JSON.stringify([${expressions.map((code) => `(() => { try { return ${code}; } catch (e) { return e.name; } })()`).join(",")}])`,
      ),
    ),
  );

/**
 * What of a Japanese range Firefox agrees on. Its patterns differ: 2026年7月1日
 * where Chromium, WebKit and FormatJS have 2026/07/01. It also writes the year
 * once when both ends share it. So this keeps the numbers in the text, in order,
 * and each end's year, and drops only the repeat of a year both ends share.
 */
const firefoxJapanese = (code: string, value: string): string => {
  const sharesYear = code.includes(`year: "numeric"`) && code.includes(ends.sameYear);
  if (code.includes(".formatRangeToParts(")) return sharesYear ? value.replace(/^(?:shared2026|startRange2026,endRange2026)$/, "2026") : value;
  const numbers = (value.match(/\d+/g) ?? []).map(Number).join(" ");
  return sharesYear ? numbers.replace(/^(2026 .*) 2026 /, "$1 ") : numbers;
};

/** Expects the server's values to equal the browser's, exactly but for `firefoxJapanese`. */
async function expectNative(page: Page, name: string, expressions: readonly string[], values: readonly string[], browser: string): Promise<void> {
  const loose = browser === "firefox" && name === "ranges-ja";
  const compared = (all: readonly string[]): string[] =>
    label(expressions, loose ? all.map((value, i) => firefoxJapanese(expressions[i] ?? "", value)) : all);
  expect(compared(values)).toEqual(compared(await native(page, expressions)));
}

const label = (expressions: readonly string[], values: readonly string[]): string[] => expressions.map((code, i) => `${code} = ${values[i]}`);

const MAIN = `package main

import (
	"embed"
	"flag"
	"log"
	"net/http"
	"os"

	"github.com/lunarhue/gosolid/go/engine/quickjs"
	"github.com/lunarhue/gosolid/go/gosolid"
)

//go:embed all:dist
var dist embed.FS

func main() {
	addr := flag.String("addr", "", "")
	flag.Parse()
	limits := quickjs.Limits{MemoryLimitBytes: 128 << 20, HeapRecycleWatermarkBytes: 96 << 20}
	app, err := gosolid.New(
		gosolid.WithDist(dist),
		gosolid.WithDevProxy(os.Getenv("GOSOLID_DEV")),
		gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{Limits: limits})),
	)
	if err != nil {
		log.Fatal(err)
	}
	log.Fatal(http.ListenAndServe(*addr, app))
}
`;
const INTL = `{ intl: { locales: ["en", "de", "ja", "pl"], timeZones: false } }`;

/** Builds an app of `routes` in `dir`, inside examples/tailwind, so packages and the Go module resolve from it. */
async function build(dir: string, routes: Readonly<Record<string, string>>, options: string): Promise<{ readonly prod: string; readonly dev: string }> {
  cpSync(join(EXAMPLE, "package.json"), join(dir, "package.json"));
  mkdirSync(join(dir, "node_modules", "@lunarhue"), { recursive: true });
  symlinkSync(join(REPO, "packages", "intl"), join(dir, "node_modules", "@lunarhue", "gosolid-intl"), "dir");
  const files = {
    "main.go": MAIN,
    "tsconfig.json": JSON.stringify({ extends: "../tsconfig.json" }),
    "vite.config.ts": `import solid from "@solidjs/vite-plugin";
import { gosolid } from "@lunarhue/gosolid-vite";
export default { plugins: [gosolid(${options}), solid({ ssr: true })] };
`,
    ...routes,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  await run(join(EXAMPLE, "node_modules", ".bin", "vite"), ["build"], { cwd: dir });
  const suffix = process.platform === "win32" ? ".exe" : "";
  const binaries = { prod: join(dir, "bin", `server${suffix}`), dev: join(dir, "bin", `dev-server${suffix}`) };
  await Promise.all([
    run("go", ["build", "-o", binaries.prod, `./${basename(dir)}`], { cwd: EXAMPLE }),
    run("go", ["build", "-tags", "gosolid_dev", "-o", binaries.dev, `./${basename(dir)}`], { cwd: EXAMPLE }),
  ]);
  return binaries;
}

test.describe("toLocale*String and date ranges", () => {
  // One worker, so the apps are built once.
  test.describe.configure({ mode: "default" });
  test.use({ timezoneId: "UTC", locale: "en-US" });

  const dirs: string[] = [];
  let intl: StartedServer | undefined;
  let bare: StartedServer | undefined;
  let dev: DevApp | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    dirs.push(mkdtempSync(join(EXAMPLE, ".e2e-intl-")), mkdtempSync(join(EXAMPLE, ".e2e-intl-")));
    const [intlDir = "", bareDir = ""] = dirs;
    const barePage = pageOf([...invalidDates, ...typedArrays]);
    const [intlApp, bareApp] = await Promise.all([build(intlDir, pages, INTL), build(bareDir, { "src/routes/page.tsx": barePage }, "")]);
    intl = await startBinary(intlApp.prod, await freePort(), "/");
    bare = await startBinary(bareApp.prod, await freePort(), "/");
    dev = await startDevApp(pages, { gosolid: INTL, binary: intlApp.dev });
  });

  test.afterAll(async () => {
    await Promise.all([intl?.stop(), bare?.stop(), dev?.stop()]);
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  for (const [name, expressions] of Object.entries(groups)) {
    test(`match the browser in production: ${name}`, async ({ page, browserName }) => {
      // Firefox can take most of the default 30 s to open its first page.
      test.setTimeout(60_000);
      const values = await rendered(page, `${intl?.url ?? ""}/${name}`);
      await expectNative(page, name, expressions, values, browserName);
    });

    test(`match the browser in dev: ${name}`, async ({ page, browserName }) => {
      test.setTimeout(60_000);
      const values = await rendered(page, `${dev?.vite ?? ""}/${name}`);
      await expectNative(page, name, expressions, values, browserName);
    });
  }

  test("render without gosolid-intl", async ({ page }) => {
    const values = await rendered(page, bare?.url ?? "");
    expect(values.slice(0, invalidDates.length)).toEqual(invalidDates.map(() => "Invalid Date"));
    // QuickJS has no locale data of its own, so these ignore the locale.
    expect(values.slice(invalidDates.length)).toEqual(["1234.5,0.25", "1000000,2500", "1234.5", "1234567", ""]);
  });
});
