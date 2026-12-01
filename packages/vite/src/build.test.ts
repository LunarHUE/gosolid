import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import { createBuilder } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { environmentsConfig, keepGitkeep, resolveBuildOptions } from "./build.js";
import { solidgo, type SolidGoPluginOptions } from "./index.js";

describe("resolveBuildOptions", () => {
  it("fills in defaults", () => {
    expect(resolveBuildOptions()).toEqual({ outDir: "dist", ssrEntry: "src/entry-server.tsx", clientEntry: "src/entry-client.tsx" });
    expect(resolveBuildOptions({ outDir: "out" }).outDir).toBe("out");
  });

  it("is on the plugin api", () => {
    expect(solidgo({ ssrEntry: "web/server.tsx" }).api?.build.ssrEntry).toBe("web/server.tsx");
  });
});

describe("environmentsConfig", () => {
  const options = resolveBuildOptions();

  it("leaves environments alone when no entry exists", () => {
    expect(environmentsConfig(options, {})).toEqual({});
  });

  it("builds the client into dist/client with a manifest", () => {
    const { client } = environmentsConfig(options, { client: options.clientEntry });
    expect(client?.build).toMatchObject({ outDir: "dist/client", manifest: true, rolldownOptions: { input: "src/entry-client.tsx" } });
  });

  it("builds the virtual entries when the app has none of its own", () => {
    const { client, ssr } = environmentsConfig(options, { client: "virtual:solidgo/entry-client.tsx", ssr: "virtual:solidgo/entry-server.tsx" });
    expect(client?.build?.rolldownOptions?.input).toBe("virtual:solidgo/entry-client.tsx");
    expect(ssr?.build?.rolldownOptions?.input).toBe("virtual:solidgo/entry-server.tsx");
  });

  it("builds ssr.js as one self-contained IIFE for QuickJS", () => {
    const { ssr } = environmentsConfig(options, { ssr: options.ssrEntry });
    expect(ssr).toMatchObject({
      consumer: "server",
      keepProcessEnv: false,
      resolve: { noExternal: true, builtins: [], conditions: ["worker", "module", "development|production"] },
      build: {
        outDir: "dist",
        emptyOutDir: false,
        target: "es2023",
        rolldownOptions: {
          input: "src/entry-server.tsx",
          platform: "neutral",
          output: { format: "iife", entryFileNames: "ssr.js", codeSplitting: false },
        },
      },
    });
  });
});

async function build(dir: string, options: SolidGoPluginOptions = {}): Promise<void> {
  const plugin = solidgo({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts", ...options });
  const builder = await createBuilder({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin] });
  await builder.buildApp();
}

describe("vite build", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const app = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "solidgo-build-"));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    root = dir;
    return dir;
  };

  const files = {
    "src/routes/layout.ts": `export const meta = { auth: { required: true } };\nexport default (props: { children: unknown }) => props.children;\n`,
    "src/routes/page.ts": `export const meta = { auth: { role: "admin" } };\nexport default () => "home";\n`,
    "src/routes/about/page.ts": `export default () => "about";\n`,
    "src/entry-server.ts": [
      `import home from "./routes/page.ts";`,
      `const g = globalThis as unknown as { __render?: (url: string) => string };`,
      `g.__render = (url) => (url === "/" ? home() : "missing:" + String(process.env.NODE_ENV));`,
      "",
    ].join("\n"),
    "src/entry-client.ts": `const routes = { "/": () => import("./routes/page.ts"), "/about": () => import("./routes/about/page.ts") };\nObject.assign(globalThis, { routes });\n`,
  };

  it("writes dist/ssr.js, dist/client/ and dist/routes.json", async () => {
    const dir = app(files);
    await build(dir);

    const ssr = readFileSync(join(dir, "dist/ssr.js"), "utf8");
    expect(ssr).not.toMatch(/\bimport\s*[({"']|\brequire\(/);
    // A bare context has no Node globals, like QuickJS.
    const context = {};
    runInNewContext(ssr, context);
    expect(runInNewContext(`__render("/")`, context)).toBe("home");
    // process.env.NODE_ENV became a string at build time.
    expect(runInNewContext(`__render("/x")`, context)).toMatch(/^missing:(production|test)$/);

    expect(JSON.parse(readFileSync(join(dir, "dist/routes.json"), "utf8"))).toMatchObject({
      version: 1,
      routes: [
        { id: "/", meta: { auth: { role: "admin" } } },
        { id: "/about", meta: { auth: { required: true } } },
      ],
    });

    const client = readdirSync(join(dir, "dist/client/assets"));
    // The entry and one chunk per route.
    expect(client.filter((file) => file.endsWith(".js"))).toHaveLength(3);
    expect(existsSync(join(dir, "dist/client/.vite/manifest.json"))).toBe(true);
  });

  it("fails when the server bundle imports a Node built-in", async () => {
    const dir = app({ ...files, "src/entry-server.ts": `import { readFileSync } from "node:fs";\nconsole.log(readFileSync);\n` });
    await expect(build(dir)).rejects.toThrow(`imports the Node built-in "node:fs" from src/entry-server.ts`);
  });

  it("keeps dist/.gitkeep and dist/client/.gitkeep", async () => {
    const dir = app({ ...files, "dist/.gitkeep": "", "dist/client/.gitkeep": "keep\n", "dist/client/stale.js": "old" });
    await build(dir);
    expect(readFileSync(join(dir, "dist/.gitkeep"), "utf8")).toBe("");
    expect(readFileSync(join(dir, "dist/client/.gitkeep"), "utf8")).toBe("keep\n");
    // The client folder was still emptied.
    expect(existsSync(join(dir, "dist/client/stale.js"))).toBe(false);
    expect(existsSync(join(dir, "dist/ssr.js"))).toBe(true);
  });

  it("adds no .gitkeep that wasn't there", async () => {
    const dir = app(files);
    await build(dir);
    expect(existsSync(join(dir, "dist/.gitkeep"))).toBe(false);
    expect(existsSync(join(dir, "dist/client/.gitkeep"))).toBe(false);
  });

  it("puts back a .gitkeep that emptying outDir deletes", async () => {
    const dir = app({ "index.html": `<script type="module" src="/src/main.ts"></script>\n`, "src/main.ts": `console.log("hi");\n`, "dist/.gitkeep": "" });
    const builder = await createBuilder({
      root: dir,
      configFile: false,
      logLevel: "silent",
      build: { emptyOutDir: true, rolldownOptions: { plugins: [keepGitkeep([])] } },
    });
    await builder.buildApp();
    expect(existsSync(join(dir, "dist/index.html"))).toBe(true);
    expect(existsSync(join(dir, "dist/.gitkeep"))).toBe(true);
  });

  it("builds as before without a server entry", async () => {
    const dir = app({ "index.html": `<script type="module" src="/src/main.ts"></script>\n`, "src/main.ts": `console.log("hi");\n` });
    await build(dir);
    expect(existsSync(join(dir, "dist/index.html"))).toBe(true);
    expect(existsSync(join(dir, "dist/ssr.js"))).toBe(false);
    expect(existsSync(join(dir, "dist/routes.json"))).toBe(false);
  });
});
