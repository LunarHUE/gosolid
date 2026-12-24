// defineClientCapability hooks in a production build, as the dogfood report in
// #246 counted them: `subscribe` once per view, `hydrate` once per value. The
// spec builds a copy of examples/tailwind with a page that has one of each.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freePort, hydrated, startBinary, type StartedServer } from "../support.ts";

const EXAMPLE = join(import.meta.dirname, "..", "..", "examples", "tailwind");

const files: Readonly<Record<string, string>> = {
  "hooks.ts": `import { defineClientCapability } from "@lunarhue/gosolid";
import { createSignal, onCleanup } from "solid-js";
const log = (line: string) => ((globalThis as any).hookLog ??= []).push(line);
export const [cached, setCached] = createSignal("empty");
defineClientCapability("item.summary", {
  hydrate(_input, value) {
    log("hydrate");
    setCached("total " + value.total);
  },
});
defineClientCapability("workspace.info", {
  subscribe() {
    log("subscribe");
    onCleanup(() => log("dispose"));
    const value = { name: "live", plan: "", region: "" };
    return { data: () => value, status: () => "success", error: () => undefined, retry: () => {} };
  },
});
`,
  "routes/layout.tsx": `import type { LayoutProps } from "./$types";
export default function RootLayout(props: LayoutProps) {
  return <main>{props.children}</main>;
}
`,
  "routes/page.tsx": `import { Link } from "@lunarhue/gosolid/router";
export default function HomePage() {
  return <Link to="/live" preload={false}>Live</Link>;
}
`,
  "routes/live/page.tsx": `import { cap, defineRoute } from "@lunarhue/gosolid";
import { Link, useRevalidator } from "@lunarhue/gosolid/router";
import { cached, setCached } from "../../hooks";
import type { PageProps } from "./$types";
export const route = defineRoute({ data: { workspace: cap("workspace.info", {}), summary: cap("item.summary", {}) } });
export default function LivePage(props: PageProps) {
  const revalidator = useRevalidator();
  return (
    <section>
      <p class="live">{props.data.workspace.data()?.name}</p>
      <p class="cached">{cached()}</p>
      <button type="button" onClick={() => setCached("edited")}>Edit</button>
      <button type="button" onClick={() => void revalidator.revalidate()}>Revalidate</button>
      <Link to="/live" search={{ filter: "x" }} preload={false}>Filter</Link>
      <Link to="/live" search={{ filter: "xx" }} preload={false}>Filter more</Link>
      <Link to="/">Home</Link>
    </section>
  );
}
`,
};

const hookLog = (page: Page): Promise<unknown> => page.evaluate(() => ("hookLog" in window ? window.hookLog : []));

test.describe("capability hooks in a production build", () => {
  // One worker, so the app builds once.
  test.describe.configure({ mode: "serial" });

  let app = "";
  let server: StartedServer | undefined;

  test.beforeAll(async () => {
    test.setTimeout(180_000);
    // Inside the example, so packages and the Go module resolve from it.
    app = mkdtempSync(join(EXAMPLE, ".e2e-hooks-"));
    for (const file of ["vite.config.ts", "package.json", "src/app.css"]) cpSync(join(EXAMPLE, file), join(app, file));
    for (const file of readdirSync(EXAMPLE).filter((name) => name.endsWith(".go") && !name.endsWith("_test.go"))) {
      cpSync(join(EXAMPLE, file), join(app, file));
    }
    writeFileSync(join(app, "tsconfig.json"), JSON.stringify({ extends: "../tsconfig.json" }));
    for (const [file, text] of Object.entries(files)) {
      const path = join(app, "src", file);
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

  for (const start of ["a cold load", "a navigation"]) {
    test(`run once after ${start}, through search changes and revalidate()`, async ({ page }) => {
      const requests: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/_data")) requests.push(request.url());
      });
      await page.goto(`${server?.url ?? ""}${start === "a cold load" ? "/live" : "/"}`);
      await hydrated(page);
      if (start === "a navigation") await page.getByRole("link", { name: "Live" }).click();
      await expect(page.locator(".live")).toHaveText("live");
      await expect(page.locator(".cached")).toHaveText("total 8");
      const opened = await hookLog(page);
      expect(opened).toHaveLength(2);
      expect(opened).toEqual(expect.arrayContaining(["subscribe", "hydrate"]));
      const loads = requests.length;

      await page.getByRole("button", { name: "Edit" }).click();
      for (const [name, search] of [["Filter", "?filter=x"], ["Filter more", "?filter=xx"]] as const) {
        await page.getByRole("link", { name, exact: true }).click();
        await expect(page).toHaveURL(`${server?.url ?? ""}/live${search}`);
      }
      await expect(page.locator(".cached")).toHaveText("edited");
      expect(await hookLog(page)).toEqual(opened);
      expect(requests).toHaveLength(loads);

      await page.getByRole("button", { name: "Revalidate" }).click();
      await expect(page.locator(".cached")).toHaveText("total 8");
      expect(await hookLog(page)).toEqual([...(Array.isArray(opened) ? opened : []), "hydrate"]);

      await page.getByRole("link", { name: "Home" }).click();
      await expect(page.locator(".live")).toHaveCount(0);
      await expect.poll(() => hookLog(page)).toEqual([...(Array.isArray(opened) ? opened : []), "hydrate", "dispose"]);
    });
  }
});
