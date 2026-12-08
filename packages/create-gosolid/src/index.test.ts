import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareFile, readTree, skipped, versionsFrom } from "./files.js";
import {
  createApp,
  detectPackageManager,
  layoutFor,
  main,
  packageManagers,
  parseArgs,
  templateFiles,
  templateShapes,
  versions,
  type TemplateOptions,
  type TemplateShape,
} from "./index.js";

// Each prompt returns the next queued answer and records its message.
const prompts = vi.hoisted(() => {
  const answers: unknown[] = [];
  const asked: string[] = [];
  const ask = (options: { message: string }): Promise<unknown> => {
    asked.push(options.message);
    return Promise.resolve(answers.shift());
  };
  return { answers, asked, ask, cancel: Symbol("cancel") };
});
vi.mock("@clack/prompts", () => ({
  intro: vi.fn<() => void>(),
  outro: vi.fn<() => void>(),
  cancel: vi.fn<() => void>(),
  isCancel: (value: unknown) => value === prompts.cancel,
  text: prompts.ask,
  select: prompts.ask,
  confirm: prompts.ask,
  multiselect: prompts.ask,
}));

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "create-gosolid-"));
  prompts.answers.length = 0;
  prompts.asked.length = 0;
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
  readonly workspaces?: readonly string[] | { readonly catalog: Record<string, string> };
  readonly scripts?: Record<string, string>;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

// Every string these parse is a package.json.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const parse = (text: string): Manifest => JSON.parse(text) as Manifest;
const manifest = (path: string): Manifest => parse(readFileSync(path, "utf8"));

const repoManifest = (dir: string): Manifest => manifest(join(import.meta.dirname, "../../..", dir, "package.json"));

function quiet() {
  const lines: string[] = [];
  return { lines, log: (m: string) => lines.push(m), error: (m: string) => lines.push(m) };
}

const run = (argv: readonly string[], out = quiet(), userAgent = "bun/1.4.2") => main(argv, { out, cwd, interactive: false, userAgent });

const files = (o: Partial<TemplateOptions> = {}): Map<string, string> =>
  templateFiles({ name: "acme", module: "acme", template: "base", pm: "bun", srcDir: true, addons: [], ...o });

/** The paths whose content fails `bad`. */
const offenders = (map: ReadonlyMap<string, string>, bad: (path: string, content: string) => boolean): string[] =>
  [...map].filter(([path, content]) => bad(path, content)).map(([path]) => path);

function parsesAsJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const interactive = (argv: readonly string[], out = quiet()) => main(argv, { out, cwd, interactive: true, userAgent: "pnpm/10.0.0" });

const get = (map: ReadonlyMap<string, string>, path: string): string => {
  const content = map.get(path);
  if (content === undefined) throw new Error(`no ${path} in ${[...map.keys()].join(", ")}`);
  return content;
};

const baseFiles = [
  ".gitignore",
  "AGENTS.md",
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
  "ssr_test.go",
  "tsconfig.json",
  "vite.config.ts",
];

const monorepoFiles = [
  ".gitignore",
  "AGENTS.md",
  "README.md",
  "apps/web/app.go",
  "apps/web/dist/.gitkeep",
  "apps/web/dist/client/.gitkeep",
  "apps/web/go.mod",
  "apps/web/main.go",
  "apps/web/package.json",
  "apps/web/src/app.tsx",
  "apps/web/src/routes/layout.tsx",
  "apps/web/src/routes/not-found.tsx",
  "apps/web/src/routes/page.tsx",
  "apps/web/tsconfig.json",
  "apps/web/vite.config.ts",
  "package.json",
  "packages/ui/package.json",
  "packages/ui/src/card.tsx",
  "packages/ui/src/index.ts",
  "packages/ui/tsconfig.json",
];

describe("base", () => {
  it("writes the default app", async () => {
    expect(await run(["my-app"])).toBe(0);
    expect(tree(join(cwd, "my-app"))).toEqual(baseFiles);

    const pkg = manifest(join(cwd, "my-app/package.json"));
    expect(pkg.name).toBe("my-app");
    expect(pkg.dependencies).toEqual({
      "@lunarhue/gosolid": versions["@lunarhue/gosolid"],
      "@solidjs/web": versions["@solidjs/web"],
      "solid-js": versions["solid-js"],
    });
    expect(Object.keys(pkg.devDependencies ?? {})).toEqual(["@lunarhue/gosolid-vite", "@solidjs/vite-plugin", "typescript", "vite"]);
    expect(pkg.scripts?.["dev"]).toBe("vite");
    expect(pkg.scripts?.["build"]).toContain("gosolid gen && vite build");
    expect(read("my-app/tsconfig.json")).not.toContain("customConditions");

    expect(read("my-app/go.mod")).toBe("module my-app\n\ngo 1.26\n");
    const mainGo = read("my-app/main.go");
    for (const want of [
      "gosolid.WithDist(dist)",
      "gosolid.WithDevProxy(dev)",
      "gosolid.WithRuntimeFactory(quickjs.Factory(quickjs.Config{}))",
      "defer func() { _ = app.Close() }()",
      "//go:embed all:dist",
      '"github.com/lunarhue/gosolid/go/engine/quickjs"',
      '"my-app:"',
    ]) {
      expect(mainGo).toContain(want);
    }
    expect(read("my-app/app.go")).toContain('SiteInfo{Name: "my-app"');
    expect(read("my-app/src/routes/page.tsx")).toContain('?? "my-app"');
    expect(read("my-app/src/app.tsx")).not.toContain("app.css");
    expect(read("my-app/vite.config.ts")).not.toContain("tailwind");
    expect(read("my-app/README.md")).toMatch(/^# my-app\n/);
    expect(read("my-app/.gitignore")).toContain("\n.gosolid/\n");
    expect(read("my-app/.gitignore")).not.toContain("capabilities.gen");
  });

  it("moves src/ into the app with --no-src", async () => {
    expect(await run(["flat", "--no-src"])).toBe(0);
    expect(tree(join(cwd, "flat"))).toEqual(baseFiles.map((path) => path.replace(/^src\//, "")).toSorted());
    expect(read("flat/vite.config.ts")).toContain('gosolid({ routesDir: "routes", go:');
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const tsconfig = JSON.parse(read("flat/tsconfig.json")) as { compilerOptions: { rootDirs: string[] }; include: string[] };
    expect(tsconfig.compilerOptions.rootDirs).toEqual(["routes", ".gosolid/types"]);
    expect(tsconfig.include).toEqual(["*.ts", "*.tsx", "routes", "components", ".gosolid/*.d.ts"]);
    // gosolid gen writes .gosolid/capabilities.gen.d.ts with or without src/.
    expect(manifest(join(cwd, "flat/package.json")).scripts?.["build"]).toContain("gosolid gen && vite build");
    expect(read("flat/.gitignore")).not.toContain("capabilities.gen");
    expect(read("flat/app.go")).not.toContain("src/");
    expect(read("flat/README.md")).toContain("`routes/` holds the pages");
  });

  it.each([
    ["src", true, "src/app.css", "src/app.tsx"],
    ["no src", false, "app.css", "app.tsx"],
  ])("adds Tailwind with --tailwind (%s)", (_, srcDir, css, entry) => {
    const out = files({ srcDir, addons: ["tailwind"] });
    expect(get(out, css)).toBe('@import "tailwindcss";\n');
    expect(get(out, entry)).toContain('\nimport "./app.css";\n');
    const vite = get(out, "vite.config.ts");
    expect(vite).toContain('import tailwindcss from "@tailwindcss/vite";\nimport { defineConfig } from "vite";');
    expect(vite).toContain("solid({ ssr: true }), tailwindcss()]");
    const pkg = parse(get(out, "package.json"));
    expect(pkg.devDependencies).toMatchObject({ tailwindcss: versions["tailwindcss"], "@tailwindcss/vite": versions["@tailwindcss/vite"] });
    expect(Object.keys(pkg.devDependencies ?? {})).toEqual(Object.keys(pkg.devDependencies ?? {}).toSorted());
  });

  it("uses --module in go.mod only", async () => {
    expect(await run(["web", "--module", "example.com/acme/web"])).toBe(0);
    expect(read("web/go.mod")).toBe("module example.com/acme/web\n\ngo 1.26\n");
    expect(read("web/app.go")).toContain('Name: "web"');
  });
});

describe("monorepo", () => {
  const cases = packageManagers.flatMap((pm) => [false, true].map((tailwind) => [pm, tailwind] as const));

  it.each(cases)("fits workspaces to %s (tailwind %s)", (pm, withTailwind) => {
    const out = files({ template: "monorepo", pm, addons: withTailwind ? ["tailwind"] : [] });
    const extra = [...(withTailwind ? ["apps/web/src/app.css"] : []), ...(pm === "pnpm" ? ["pnpm-workspace.yaml"] : [])];
    expect([...out.keys()]).toEqual([...monorepoFiles, ...extra].toSorted());

    const root = parse(get(out, "package.json"));
    expect(root.name).toBe("acme");
    expect(root.workspaces).toEqual(pm === "pnpm" ? undefined : ["apps/*", "packages/*"]);
    expect(out.get("pnpm-workspace.yaml")).toBe(pm === "pnpm" ? 'packages:\n  - "apps/*"\n  - "packages/*"\n' : undefined);
    const script = { bun: "bun run --filter @acme/web dev", pnpm: "pnpm --filter @acme/web dev", npm: "npm run dev -w @acme/web" }[pm];
    expect(root.scripts?.["dev"]).toBe(script);
    expect(Object.values(root.scripts ?? {}).every((line) => line.startsWith(pm))).toBe(true);

    const web = parse(get(out, "apps/web/package.json"));
    expect(web.name).toBe("@acme/web");
    expect(web.dependencies?.["@acme/ui"]).toBe(pm === "npm" ? "*" : "workspace:*");
    expect(web.dependencies?.["@lunarhue/gosolid"]).toBe(versions["@lunarhue/gosolid"]);
    expect(Object.keys(web.dependencies ?? {})).toEqual(Object.keys(web.dependencies ?? {}).toSorted());
    expect(parse(get(out, "packages/ui/package.json")).name).toBe("@acme/ui");
    expect(get(out, "apps/web/src/routes/page.tsx")).toContain('import { Card } from "@acme/ui";');
    expect(get(out, "README.md")).toContain(`${pm} install`);
    expect(get(out, "README.md")).toContain(`${pm} run dev`);

    expect(out.get("apps/web/src/app.css")).toBe(withTailwind ? '@import "tailwindcss";\n@source "../../../packages/ui/src";\n' : undefined);
    expect(get(out, "apps/web/src/app.tsx").includes('import "./app.css";')).toBe(withTailwind);
    expect(get(out, "apps/web/vite.config.ts").includes("tailwind")).toBe(withTailwind);
    expect("tailwindcss" in (web.devDependencies ?? {})).toBe(withTailwind);
  });

  it("scans packages/ui from app.css without src/", () => {
    const out = files({ template: "monorepo", srcDir: false, addons: ["tailwind"] });
    expect(get(out, "apps/web/app.css")).toBe('@import "tailwindcss";\n@source "../../packages/ui/src";\n');
    expect(get(out, "apps/web/vite.config.ts")).toContain('routesDir: "routes"');
    expect(get(out, "apps/web/tsconfig.json")).toContain('"include": ["*.ts", "*.tsx", "routes", ".gosolid/*.d.ts"]');
    expect(get(out, ".gitignore")).not.toContain("capabilities.gen");
    // packages/ui keeps its own src/.
    expect(out.has("packages/ui/src/card.tsx")).toBe(true);
    expect([...out.keys()].filter((path) => path.startsWith("apps/web/src/"))).toEqual([]);
  });

  it("puts go.mod in apps/web and prints how to fetch the SDK there", async () => {
    const out = quiet();
    expect(await run(["mono", "--template", "monorepo", "--pm", "pnpm", "--module", "example.com/mono"], out)).toBe(0);
    expect(read("mono/apps/web/go.mod")).toBe("module example.com/mono\n\ngo 1.26\n");
    const printed = out.lines.join("\n");
    expect(printed).toContain("(cd apps/web && go get github.com/lunarhue/gosolid/go@latest)");
    expect(printed).toContain("pnpm install");
    expect(printed).toContain("pnpm run dev");
  });
});

describe("every combination", () => {
  const all = templateShapes.flatMap((template) =>
    packageManagers.flatMap((pm) => [true, false].flatMap((srcDir) => [false, true].map((tailwind) => ({ template, pm, srcDir, tailwind })))),
  );

  it.each(all)("$template $pm src:$srcDir tailwind:$tailwind leaves nothing of the repo behind", ({ template, pm, srcDir, tailwind }) => {
    const out = files({ template, pm, srcDir, addons: tailwind ? ["tailwind"] : [] });
    for (const leftover of ["catalog:", "gosolid-app", "undefined", "@lunarhue/source"]) {
      expect(offenders(out, (_, content) => content.includes(leftover))).toEqual([]);
    }
    expect(offenders(out, (_, content) => /"@lunarhue\/[^"]+": "workspace:/.test(content))).toEqual([]);
    expect(offenders(out, (path, content) => path.endsWith("go.mod") && /replace|require/.test(content))).toEqual([]);
    expect(offenders(out, (path, content) => path.endsWith(".json") && !parsesAsJson(content))).toEqual([]);
    const layout = layoutFor(template, srcDir);
    expect(out.has(layout.appEntry)).toBe(true);
    expect(out.has(layout.appPackageJson)).toBe(true);
    expect(out.has(layout.viteConfig)).toBe(true);
    expect(out.has(layout.cssEntry)).toBe(tailwind);
    expect(get(out, layout.viteConfig).includes('routesDir: "routes"')).toBe(!srcDir);
  });
});

describe("createApp", () => {
  it("refuses a folder with files in it unless --force", async () => {
    mkdirSync(join(cwd, "taken"));
    writeFileSync(join(cwd, "taken", "notes.txt"), "keep me");
    const out = quiet();
    expect(await run(["taken"], out)).toBe(1);
    expect(out.lines.join("\n")).toContain("taken isn't empty");
    expect(tree(join(cwd, "taken"))).toEqual(["notes.txt"]);

    expect(await run(["taken", "--force"])).toBe(0);
    expect(tree(join(cwd, "taken"))).toContain("main.go");
    expect(read("taken/notes.txt")).toBe("keep me");
  });

  it("writes into an empty folder", () => {
    mkdirSync(join(cwd, "empty"));
    expect(createApp({ dir: "empty" }, cwd)).toContain("go.mod");
  });

  it("refuses unsafe names, module paths, bad flags and a file in the way", async () => {
    writeFileSync(join(cwd, "file"), "");
    const cases = [
      ["My App"],
      ["-x"],
      ["node_modules"],
      ["UPPER"],
      ["ok", "--module", "../evil"],
      ["ok", "--module", "a b"],
      ["ok", "--template", "huge"],
      ["ok", "--pm", "yarn"],
      ["file"],
      [],
      ["--yes"],
    ];
    const results = await Promise.all(
      cases.map(async (argv) => {
        const out = quiet();
        return [await run(argv, out), out.lines[0]?.startsWith("create-gosolid: ")];
      }),
    );
    expect(results).toEqual(cases.map(() => [1, true]));
    expect(readdirSync(cwd)).toEqual(["file"]);
  });

  it("uses the package manager that ran it", async () => {
    const out = quiet();
    expect(await run(["app", "--template", "monorepo"], out, "npm/11.0.0 node/v24.0.0")).toBe(0);
    expect(manifest(join(cwd, "app/apps/web/package.json")).dependencies?.["@app/ui"]).toBe("*");
    expect(out.lines.join("\n")).toContain("npm run dev");
  });
});

describe("parseArgs", () => {
  it("reads every flag form", () => {
    expect(parseArgs(["app", "--module=example.com/app", "--tailwind", "--force"])).toEqual({
      dir: "app",
      module: "example.com/app",
      template: undefined,
      pm: undefined,
      srcDir: undefined,
      addons: ["tailwind"],
      force: true,
      yes: false,
    });
    expect(parseArgs(["--template", "monorepo", "--pm=pnpm", "--no-src", "-y", "app"])).toMatchObject({
      dir: "app",
      template: "monorepo",
      pm: "pnpm",
      srcDir: false,
      addons: undefined,
      yes: true,
    });
    expect(parseArgs([])).toMatchObject({ dir: undefined });
    expect(parseArgs(["--help"])).toBeUndefined();
    expect(parseArgs(["a", "-h"])).toBeUndefined();
    expect(() => parseArgs(["a", "b"])).toThrow("unexpected argument b");
    expect(() => parseArgs(["a", "--module"])).toThrow("--module needs a value");
    expect(() => parseArgs(["a", "--pm", "--force"])).toThrow("--pm needs a value");
    expect(() => parseArgs(["a", "--template=x"])).toThrow("--template must be base, monorepo");
    expect(() => parseArgs(["a", "--pm", "yarn"])).toThrow("--pm must be bun, pnpm, npm");
    expect(() => parseArgs(["a", "--nope"])).toThrow("unknown option --nope");
  });
});

describe("detectPackageManager", () => {
  it.each([
    ["bun/1.4.2 npm/? node/v24.0.0 linux x64", "bun"],
    ["pnpm/10.0.0 npm/? node/v24.0.0 linux x64", "pnpm"],
    ["npm/11.0.0 node/v24.0.0 linux x64 workspaces/false", "npm"],
    ["yarn/4.0.0 npm/? node/v24.0.0", "bun"],
    ["", "bun"],
  ] as const)("reads %j as %s", (agent, pm) => {
    expect(detectPackageManager(agent)).toBe(pm);
  });
});

describe("prompts", () => {
  it("asks for each setting, in order, when no folder is given", async () => {
    prompts.answers.push("asked", "npm", "monorepo", false, "example.com/asked", ["tailwind"]);
    expect(await interactive([])).toBe(0);
    expect(prompts.asked).toEqual([
      "Where should the app go?",
      "Package manager",
      "Template",
      "Keep app.tsx and routes/ in a src/ folder?",
      "Go module path",
      "Add-ons",
    ]);
    expect(read("asked/apps/web/go.mod")).toBe("module example.com/asked\n\ngo 1.26\n");
    expect(read("asked/apps/web/app.css")).toContain("@source");
    expect(manifest(join(cwd, "asked/apps/web/package.json")).dependencies?.["@asked/ui"]).toBe("*");
  });

  it("skips what the flags give", async () => {
    prompts.answers.push("flagged", "base");
    expect(await interactive(["--pm", "bun", "--no-src", "--module", "m", "--tailwind"])).toBe(0);
    expect(prompts.asked).toEqual(["Where should the app go?", "Template"]);
    expect(tree(join(cwd, "flagged"))).toContain("app.css");
  });

  it("confirms before writing into a folder with files", async () => {
    mkdirSync(join(cwd, "full"));
    writeFileSync(join(cwd, "full", "x"), "");
    prompts.answers.push("full", false);
    expect(await interactive([])).toBe(1);
    expect(prompts.asked).toEqual(["Where should the app go?", "full isn't empty. Write into it anyway?"]);
    expect(tree(join(cwd, "full"))).toEqual(["x"]);
  });

  it("stops on cancel", async () => {
    prompts.answers.push("stopped", prompts.cancel);
    expect(await interactive([])).toBe(1);
    expect(readdirSync(cwd)).toEqual([]);
  });

  it("never prompts when given a folder", async () => {
    expect(await interactive(["direct"])).toBe(0);
    expect(prompts.asked).toEqual([]);
    expect(tree(join(cwd, "direct"))).toEqual(baseFiles);
  });
});

describe("files", () => {
  it("pins versions that match the workspace", () => {
    const workspaces = repoManifest(".").workspaces;
    const catalog = workspaces !== undefined && "catalog" in workspaces ? workspaces.catalog : {};
    expect(versions["@lunarhue/gosolid"]).toBe(`^${repoManifest("packages/router").version}`);
    expect(versions["@lunarhue/gosolid-vite"]).toBe(`^${repoManifest("packages/vite").version}`);
    expect(versions["@lunarhue/gosolid"]).toBe(`^${repoManifest("packages/create-gosolid").version}`);
    expect(versions).toEqual(versionsFrom(catalog, repoManifest("packages/create-gosolid").version));
    expect(() => versionsFrom({}, "1.0.0")).toThrow("the workspace catalog has no");
  });

  it("prepares package.json, go.mod and tsconfig.json for a new app", () => {
    const ranges = { "@lunarhue/gosolid": "^1.0.0", vite: "^8.0.0" };
    expect(prepareFile("a/package.json", '{ "@lunarhue/gosolid": "workspace:*", "@x/ui": "workspace:*", "vite": "catalog:" }', ranges)).toBe(
      '{ "@lunarhue/gosolid": "^1.0.0", "@x/ui": "workspace:*", "vite": "^8.0.0" }',
    );
    expect(() => prepareFile("package.json", '{ "react": "catalog:" }', ranges)).toThrow("no version for react");
    expect(prepareFile("go.mod", "module x\n\ngo 1.26\n\nrequire github.com/lunarhue/gosolid/go v0.0.0\n\nreplace github.com/lunarhue/gosolid/go => ../../go\n", ranges)).toBe(
      "module x\n\ngo 1.26\n",
    );
    expect(prepareFile("tsconfig.json", '{\n  "a": 1,\n  "customConditions": ["@lunarhue/source"],\n  "b": 2\n}\n', ranges)).toBe('{\n  "a": 1,\n  "b": 2\n}\n');
    expect(prepareFile("main.go", "workspace:* catalog:", ranges)).toBe("workspace:* catalog:");
  });

  it("skips what a template's checkout grows", () => {
    const kept = ["go.mod", "dist/.gitkeep", "dist/client/.gitkeep", "src/routes/page.tsx", "apps/web/dist/.gitkeep"];
    const dropped = [
      "node_modules/x/index.js",
      "dist/ssr.js",
      "dist/client/assets/a.js",
      ".gosolid/types/$types.d.ts",
      "bin/server",
      "tsconfig.tsbuildinfo",
      "src/capabilities.gen.ts",
      "apps/web/dist/routes.json",
    ];
    expect(kept.filter((path) => skipped(path))).toEqual([]);
    expect(dropped.filter((path) => !skipped(path))).toEqual([]);
  });

  it("reads templates whose files are valid placeholders, not {{...}}", () => {
    for (const shape of templateShapes satisfies readonly TemplateShape[]) {
      const found = readTree(join(import.meta.dirname, "../templates", shape));
      expect(found.size).toBeGreaterThan(10);
      expect(offenders(found, (_, content) => content.includes("{{"))).toEqual([]);
    }
  });
});
