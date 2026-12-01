import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, main, parseArgs, templateFiles, versions } from "./index.js";

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "create-solidgo-"));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

/** Every file under `dir`, relative to it, sorted. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)))
    .toSorted();
}

const read = (path: string): string => readFileSync(join(cwd, path), "utf8");

/** A package.json, of the shape the tests read. */
interface Manifest {
  readonly name?: string;
  readonly version: string;
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly workspaces?: { readonly catalog: Record<string, string> };
}

function manifest(path: string): Manifest {
  // Every file this reads is a package.json.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return JSON.parse(readFileSync(path, "utf8")) as Manifest;
}

const packageVersion = (dir: string): string => manifest(join(import.meta.dirname, `../../${dir}/package.json`)).version;

function quiet() {
  const lines: string[] = [];
  return { lines, log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
}

const baseFiles = [
  ".gitignore",
  "README.md",
  "app.go",
  "dist/.gitkeep",
  "dist/client/.gitkeep",
  "go.mod",
  "main.go",
  "package.json",
  "src/app.tsx",
  "src/routes/layout.tsx",
  "src/routes/not-found.tsx",
  "src/routes/page.tsx",
  "tsconfig.json",
  "vite.config.ts",
];

describe("createApp", () => {
  it("writes the default app", async () => {
    expect(await main(["my-app"], { out: quiet(), cwd })).toBe(0);
    expect(tree(join(cwd, "my-app"))).toEqual(baseFiles);

    const pkg = manifest(join(cwd, "my-app/package.json"));
    expect(pkg.name).toBe("my-app");
    expect(pkg.dependencies).toEqual({
      "@lunarhue/solidgo": versions["@lunarhue/solidgo"],
      "@solidjs/web": versions["@solidjs/web"],
      "solid-js": versions["solid-js"],
    });
    expect(Object.keys(pkg.devDependencies ?? {})).toEqual(["@lunarhue/solidgo-vite", "@solidjs/vite-plugin", "typescript", "vite"]);
    expect(pkg.scripts?.["dev"]).toBe("vite");
    expect(() => JSON.parse(read("my-app/tsconfig.json")) as unknown).not.toThrow();

    expect(read("my-app/go.mod")).toBe("module my-app\n\ngo 1.26\n");
    const mainGo = read("my-app/main.go");
    for (const want of [
      "solidgo.WithDist(dist)",
      "solidgo.WithDevProxy(dev)",
      "solidgo.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))",
      "solidgo.WithLogger(solidgo.LoggerConfig{SetDefault: true})",
      "defer func() { _ = app.Close() }()",
      'slog.Info("listening"',
      "//go:embed all:dist",
      '"github.com/lunarhue/solidgo/go/engine/quickjs"',
    ]) {
      expect(mainGo).toContain(want);
    }
    expect(read("my-app/app.go")).toContain('app.Handle("site.info", solidgo.NewLoaderNoInput(');
    expect(read("my-app/src/routes/page.tsx")).toContain('site: cap("site.info", {})');
    expect(read("my-app/src/app.tsx")).not.toContain("app.css");
    expect(read("my-app/vite.config.ts")).not.toContain("tailwind");
    expect(read("my-app/src/routes/layout.tsx")).not.toContain("class=");
  });

  it("adds Tailwind with --tailwind", async () => {
    expect(await main(["web", "--tailwind", "--module", "example.com/acme/web"], { out: quiet(), cwd })).toBe(0);
    expect(tree(join(cwd, "web"))).toEqual([...baseFiles, "src/app.css"].toSorted());

    const pkg = manifest(join(cwd, "web/package.json"));
    expect(pkg.devDependencies).toMatchObject({ tailwindcss: versions.tailwindcss, "@tailwindcss/vite": versions["@tailwindcss/vite"] });
    expect(read("web/src/app.css")).toBe('@import "tailwindcss";\n');
    expect(read("web/src/app.tsx")).toContain('import "./app.css";');
    const vite = read("web/vite.config.ts");
    expect(vite).toContain('import tailwindcss from "@tailwindcss/vite";');
    expect(vite).toContain("tailwindcss()]");
    expect(read("web/src/routes/layout.tsx")).toContain('class="min-h-screen');
    expect(read("web/src/routes/page.tsx")).toContain('class="text-3xl');
    expect(read("web/go.mod")).toBe("module example.com/acme/web\n\ngo 1.26\n");
  });

  it("refuses a folder with files in it unless --force", async () => {
    mkdirSync(join(cwd, "taken"));
    writeFileSync(join(cwd, "taken", "notes.txt"), "keep me");
    const out = quiet();
    expect(await main(["taken"], { out, cwd })).toBe(1);
    expect(out.lines.join("\n")).toContain("taken isn't empty");
    expect(tree(join(cwd, "taken"))).toEqual(["notes.txt"]);

    expect(await main(["taken", "--force"], { out: quiet(), cwd })).toBe(0);
    expect(tree(join(cwd, "taken"))).toContain("main.go");
    expect(read("taken/notes.txt")).toBe("keep me");
  });

  it("writes into an empty folder", () => {
    mkdirSync(join(cwd, "empty"));
    expect(createApp({ dir: "empty" }, cwd)).toContain("go.mod");
  });

  it("refuses unsafe names, module paths and a file in the way", async () => {
    writeFileSync(join(cwd, "file"), "");
    const cases = [["My App"], ["-x"], ["node_modules"], ["UPPER"], ["ok", "--module", "../evil"], ["ok", "--module", "a b"], ["file"]];
    const results = await Promise.all(cases.map(async (argv) => {
      const out = quiet();
      return [await main(argv, { out, cwd }), out.lines[0]?.startsWith("create-solidgo: ")];
    }));
    expect(results).toEqual(cases.map(() => [1, true]));
    expect(readdirSync(cwd)).toEqual(["file"]);
  });
});

describe("parseArgs", () => {
  it("reads every flag form", () => {
    expect(parseArgs(["app", "--module=example.com/app", "--tailwind", "--force"])).toEqual({
      dir: "app",
      module: "example.com/app",
      tailwind: true,
      force: true,
    });
    expect(parseArgs(["--help"])).toBeUndefined();
    expect(() => parseArgs([])).toThrow("give the folder");
    expect(() => parseArgs(["a", "b"])).toThrow("unexpected argument b");
    expect(() => parseArgs(["a", "--module"])).toThrow("--module needs");
  });
});

describe("templates", () => {
  it("pin versions that match the workspace", () => {
    const catalog = manifest(join(import.meta.dirname, "../../../package.json")).workspaces?.catalog ?? {};
    expect(versions["@lunarhue/solidgo"]).toBe(`^${packageVersion("router")}`);
    expect(versions["@lunarhue/solidgo-vite"]).toBe(`^${packageVersion("vite")}`);
    expect(versions["@lunarhue/solidgo"]).toBe(`^${packageVersion("create-solidgo")}`);
    const thirdParty = Object.entries(versions).filter(([name]) => !name.startsWith("@lunarhue/"));
    expect(Object.fromEntries(thirdParty)).toEqual(Object.fromEntries(thirdParty.map(([name]) => [name, `^${catalog[name]}`])));
  });

  it("leave no undefined in a template", () => {
    const holes = [false, true].flatMap((tailwind) =>
      Object.entries(templateFiles({ name: "x", module: "x", template: "base", pm: "bun", srcDir: true, addons: tailwind ? ["tailwind"] : [] })).flatMap(([path, content]) => (content.includes("undefined") ? [path] : [])),
    );
    expect(holes).toEqual([]);
  });
});
