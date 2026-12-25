import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { createBuilder, defaultClientConditions, resolveConfig, type ConfigEnv, type InlineConfig, type Plugin, type UserConfig } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSsrBundler, environmentsConfig, keepGitkeep, resolveBuildOptions, ssrMinify } from "./build.js";
import { gosolid, type GoSolidPluginOptions } from "./index.js";
import { writeRouteTypes } from "./typegen.js";

// Counts writeRouteTypes calls while keeping what it does.
vi.mock("./typegen.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./typegen.js")>();
  return { ...actual, writeRouteTypes: vi.fn<typeof actual.writeRouteTypes>(actual.writeRouteTypes) };
});

// The route ids a bundle whose entry sets globalThis.ids lists.
const bundledIds = (code: string): unknown => {
  const scope: { ids?: string[] } = {};
  runInNewContext(code, scope);
  return scope.ids;
};

// Stands in for @solidjs/vite-plugin, which picks its dev mode in config().
const solidStub = (commands: string[], object = false): Plugin => {
  const config = (_: UserConfig, env: ConfigEnv): void => void commands.push(env.command);
  return { name: "solid", enforce: "pre", config: object ? { handler: config } : config };
};

describe("resolveBuildOptions", () => {
  it("fills in defaults", () => {
    expect(resolveBuildOptions()).toEqual({ outDir: "dist", ssrEntry: "src/entry-server.tsx", clientEntry: "src/entry-client.tsx" });
    expect(resolveBuildOptions({ outDir: "out" }).outDir).toBe("out");
  });

  it("is on the plugin api", () => {
    expect(gosolid({ ssrEntry: "web/server.tsx" }).api?.build.ssrEntry).toBe("web/server.tsx");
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
    const { client, ssr } = environmentsConfig(options, { client: "virtual:gosolid/entry-client.tsx", ssr: "virtual:gosolid/entry-server.tsx" });
    expect(client?.build?.rolldownOptions?.input).toBe("virtual:gosolid/entry-client.tsx");
    expect(ssr?.build?.rolldownOptions?.input).toBe("virtual:gosolid/entry-server.tsx");
  });

  it("leaves the ssr build's minify alone unless asked", () => {
    expect(environmentsConfig(options, { ssr: options.ssrEntry }).ssr?.build).not.toHaveProperty("minify");
    expect(environmentsConfig(options, { ssr: options.ssrEntry }, "oxc").ssr?.build?.minify).toBe("oxc");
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

describe("ssrMinify", () => {
  it("minifies a production build", () => {
    expect(ssrMinify({}, "build", false)).toBe("oxc");
  });

  it("leaves an app's own build.minify alone", () => {
    expect(ssrMinify({ build: { minify: false } }, "build", false)).toBeUndefined();
    expect(ssrMinify({ build: { minify: "terser" } }, "build", false)).toBeUndefined();
    expect(ssrMinify({ environments: { ssr: { build: { minify: false } } } }, "build", false)).toBeUndefined();
  });

  it("never minifies the dev server's ssr.js", () => {
    expect(ssrMinify({}, "build", true)).toBe(false);
    expect(ssrMinify({ build: { minify: true } }, "build", true)).toBe(false);
  });

  it("leaves the dev server itself alone", () => {
    expect(ssrMinify({}, "serve", false)).toBeUndefined();
  });
});

async function build(dir: string, options: GoSolidPluginOptions = {}, config: InlineConfig = {}): Promise<void> {
  const plugin = gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts", ...options });
  const builder = await createBuilder({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin], ...config });
  await builder.buildApp();
}

const brandLayout = (rest: string): Record<string, string> => ({
  "src/lib/brand.server.ts": `export const brand = "SECRET";\n`,
  "src/routes/layout.ts": `import { brand } from "../lib/brand.server";\nexport function Document() { return brand; }\n${rest}\n`,
  "src/routes/page.ts": `export default () => "home";\n`,
});

// A route module that takes ms to load.
const slow = (ms: number, role: string): string =>
  `await new Promise((done) => setTimeout(done, ${ms}));\nexport const route = { meta: { auth: { role: "${role}" } } };\nexport default () => null;\n`;

// Runs ssr.js the way QuickJS would and checks it still renders.
function renders(ssr: string): void {
  const context = {};
  runInNewContext(ssr, context);
  expect(runInNewContext(`__render("/")`, context)).toBe("page:/");
}

describe("vite build", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const app = (files: Record<string, string>): string => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-build-"));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    root = dir;
    return dir;
  };

  const files = {
    "src/routes/layout.ts": `export const route = { meta: { auth: { required: true } } };\nexport default (props: { children: unknown }) => props.children;\n`,
    "src/routes/page.ts": `export const route = { meta: { auth: { role: "admin" } } };\nexport default () => "home";\n`,
    "src/routes/about/page.ts": `export default () => "about";\n`,
    "src/entry-server.ts": [
      `import home from "./routes/page.ts";`,
      `const g = globalThis as unknown as { __render?: (url: string) => string };`,
      `g.__render = (url) => (url === "/" ? home() : "missing:" + String(process.env.NODE_ENV));`,
      "",
    ].join("\n"),
    "src/entry-client.ts": `const routes = { "/": () => import("./routes/page.ts"), "/about": () => import("./routes/about/page.ts") };\nObject.assign(globalThis, { routes });\n`,
  };

  // Every file a build writes, by path, when the about page's source starts with `contract`.
  const output = async (contract: string): Promise<Record<string, string>> => {
    const dir = app({
      ...files,
      "src/routes/about/page.ts": `${contract}${files["src/routes/about/page.ts"]}`,
      "src/contracts.ts": `export type Edit = { result: "contract-only" };\n`,
    });
    await build(dir, {}, { build: { sourcemap: false } });
    const dist = join(dir, "dist");
    const paths = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((path) => statSync(join(dist, path)).isFile());
    const read = Object.fromEntries(paths.map((path) => [path, readFileSync(join(dist, path), "utf8")]));
    rmSync(dir, { recursive: true, force: true });
    return read;
  };

  it("builds the same files whether or not a page exports a RouteContract type", async () => {
    const plain = await output("");
    expect(Object.keys(plain)).toContain("routes.json");
    expect(await output(`export type RouteContract = { input?: { seed: string }; result: "contract-only" };\n`)).toEqual(plain);
    expect(await output(`import type { Edit } from "../../contracts";\nexport type { Edit as RouteContract };\n`)).toEqual(plain);
  }, 30_000);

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

  // An entry whose local name survives only when ssr.js isn't minified.
  const named = {
    ...files,
    "src/entry-server.ts": [
      `const g = globalThis as unknown as { __render?: (url: string) => string };`,
      `function unminifiedLocalName(url: string): string {`,
      `  return "page:" + url;`,
      `}`,
      `g.__render = unminifiedLocalName;`,
      "",
    ].join("\n"),
  };

  it("minifies dist/ssr.js", async () => {
    const dir = app(named);
    await build(dir);
    const ssr = readFileSync(join(dir, "dist/ssr.js"), "utf8");
    expect(ssr).not.toContain("unminifiedLocalName");
    renders(ssr);
  });

  it("keeps dist/ssr.js as is when the app sets build.minify: false", async () => {
    const dir = app(named);
    await build(dir, {}, { build: { minify: false } });
    const ssr = readFileSync(join(dir, "dist/ssr.js"), "utf8");
    expect(ssr).toContain("unminifiedLocalName");
    renders(ssr);
  });

  it("keeps the dev server's ssr.js unminified, even with build.minify: true", async () => {
    const dir = app(named);
    const plugin = gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" });
    const config = await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin], build: { minify: true } }, "serve");
    const ssr = await createSsrBundler(config).bundle();
    expect(ssr).toContain("unminifiedLocalName");
    renders(ssr);
  });

  it("bundles the dev ssr.js for the routes it is asked for, one build at a time", async () => {
    const dir = app({
      ...files,
      "src/entry-server.ts": `import { routes } from "virtual:gosolid/routes";\n(globalThis as unknown as { ids: string[] }).ids = routes.map((route) => route.id);\n`,
    });
    const plugin = gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" });
    const config = await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin] }, "serve");
    const bundler = createSsrBundler(config);
    // Started together, each build still gets its own routes.
    const [about, home, all] = await Promise.all([bundler.bundle(["/about"]), bundler.bundle(["/"]), bundler.bundle()]);
    expect(bundledIds(about)).toEqual(["/about"]);
    expect(bundledIds(home)).toEqual(["/"]);
    expect(bundledIds(all)).toEqual(["/", "/about"]);
  });

  it.each(["dist", "build/web/out"])("maps dev ssr.js frames to paths from the app root, with outDir %s", async (outDir) => {
    const dir = app({
      ...files,
      "src/entry-server.ts": `import { explode } from "../lib/explode";\nimport { dep } from "throwing-lib";\nObject.assign(globalThis, { explode, dep });\n`,
      "lib/explode.ts": `export function explode(): never {\n  throw new Error("boom");\n}\n`,
      "node_modules/throwing-lib/package.json": JSON.stringify({ name: "throwing-lib", type: "module", exports: "./index.js" }),
      "node_modules/throwing-lib/index.js": `export function dep() {\n  throw new Error("dep");\n}\n`,
    });
    const plugin = gosolid({ outDir, ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" });
    const config = await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins: [plugin] }, "serve");
    const bundler = createSsrBundler(config);
    const lines = (await bundler.bundle()).split("\n");
    const frame = (text: string): string => {
      const line = lines.findIndex((code) => code.includes(text));
      return `at f (ssr.js:${line + 1}:${(lines[line] ?? "").indexOf("throw") + 1})`;
    };
    expect(bundler.symbolicate(frame(`Error("boom")`))).toBe("at f (lib/explode.ts:2:3)");
    expect(bundler.symbolicate(frame(`Error("boom")`), undefined, true)).toBe(`at f (${config.root}/lib/explode.ts:2:3)`);
    expect(bundler.symbolicate(frame(`Error("dep")`))).toBe("at f (node_modules/throwing-lib/index.js:2:3)");
  });

  it("has Solid compile the dev ssr.js in dev mode, and leaves other plugins on the build command", async () => {
    for (const object of [false, true]) {
      const dir = app(files);
      const solid: string[] = [];
      const other: string[] = [];
      const stub = solidStub(solid, object);
      const hook = stub.config;
      const plugins = [
        [Promise.resolve([stub])],
        { name: "other", config: (_: UserConfig, env: ConfigEnv) => void other.push(env.command) },
        gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" }),
      ];
      const config = await resolveConfig({ root: dir, configFile: false, logLevel: "silent", plugins }, "serve");
      await createSsrBundler(config).bundle();
      // One call for the dev server, then one each time the builder resolves the config.
      expect(solid.length).toBeGreaterThan(1);
      expect(new Set(solid)).toEqual(new Set(["serve"]));
      expect(other).toEqual(["serve", ...Array.from({ length: solid.length - 1 }, () => "build")]);
      expect(stub.config).toBe(hook);
    }
  });

  it("has Solid compile a production build in build mode", async () => {
    const commands: string[] = [];
    await build(app(files), {}, { plugins: [solidStub(commands), gosolid({ ssrEntry: "src/entry-server.ts", clientEntry: "src/entry-client.ts" })] });
    // The last call is the short-lived dev server that reads routes.json.
    expect(commands.pop()).toBe("serve");
    expect(new Set(commands)).toEqual(new Set(["build"]));
  });

  it("lists routes in scan order however long each module takes to load", async () => {
    // Earlier routes load slower, so the imports finish in reverse.
    const names = ["p1", "p2", "p3", "p4", "p5", "p6"];
    const pages = Object.fromEntries(names.map((name, i) => [`src/routes/${name}/page.ts`, slow((names.length - i) * 15, name)]));
    const dir = app({ ...files, ...pages });
    await build(dir);
    const manifest: unknown = JSON.parse(readFileSync(join(dir, "dist/routes.json"), "utf8"));
    expect(manifest).toMatchObject({
      routes: [{ id: "/" }, { id: "/about" }, ...names.map((name) => ({ id: `/${name}`, meta: { auth: { role: name } } }))],
    });

    // A second build writes the same bytes.
    const first = readFileSync(join(dir, "dist/routes.json"), "utf8");
    await build(dir);
    expect(readFileSync(join(dir, "dist/routes.json"), "utf8")).toBe(first);
  });

  it("writes route types once per build, not in the routes.json server", async () => {
    const dir = app(files);
    vi.mocked(writeRouteTypes).mockClear();
    await build(dir);
    // The client and ssr builds see the same routes; the internal server writes nothing.
    expect(vi.mocked(writeRouteTypes)).toHaveBeenCalledTimes(1);
    expect(existsSync(join(dir, ".gosolid/routes.gen.d.ts"))).toBe(true);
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

const widget = `export const name = "WIDGET_MARKER";\nexport default () => window.location.href;\n`;
const render = (body: string): string =>
  `const g = globalThis as unknown as { __render?: () => unknown };\ng.__render = ${body};\n`;
const clientJs = (dir: string): string =>
  readdirSync(join(dir, "dist/client/assets"))
    .filter((file) => file.endsWith(".js"))
    .map((file) => readFileSync(join(dir, "dist/client/assets", file), "utf8"))
    .join("\n");

// The chunks the page loads before anything imports lazily.
const entryJs = (dir: string): string =>
  readdirSync(join(dir, "dist/client/assets"))
    .filter((file) => /^entry-client.*\.js$/.test(file))
    .map((file) => readFileSync(join(dir, "dist/client/assets", file), "utf8"))
    .join("\n");

describe("client/server boundaries", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  // Inside the package, so the app resolves @solidjs/web and @lunarhue/gosolid
  // from the package's own node_modules, the router from source.
  const packageDir = fileURLToPath(new URL("..", import.meta.url));
  const source: InlineConfig = {
    environments: {
      client: { resolve: { conditions: ["@lunarhue/source", ...defaultClientConditions] } },
      ssr: { resolve: { conditions: ["@lunarhue/source"] } },
    },
  };
  const app = (files: Record<string, string>, inPackage = false): string => {
    const dir = mkdtempSync(inPackage ? join(packageDir, ".build-boundaries-") : join(tmpdir(), "gosolid-build-"));
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    root = dir;
    return dir;
  };
  it("fails when the server bundle imports a *.client module", async () => {
    const dir = app({
      "src/widget.client.ts": widget,
      "src/entry-server.ts": `import { name } from "./widget.client.ts";\n${render("() => name")}`,
      "src/entry-client.ts": `console.log("client");\n`,
    });
    await expect(build(dir)).rejects.toThrow(
      "gosolid[GS101]: the server bundle imports the browser-only module src/widget.client.ts from src/entry-server.ts. Load it with clientOnly",
    );
  });

  it("fails when the browser build imports a *.server module", async () => {
    const dir = app({
      "src/db.server.ts": `export const secret = "SECRET";\n`,
      "src/entry-server.ts": render(`() => "ok"`),
      "src/entry-client.ts": `import { secret } from "./db.server";\nconsole.log(secret);\n`,
    });
    await expect(build(dir)).rejects.toThrow("gosolid[GS102]: the browser build imports the server-only module src/db.server.ts from src/entry-client.ts.");
  });

  it("fails when the browser build imports the server entry", async () => {
    const dir = app({
      "src/entry-server.ts": `export const secret = "SECRET";\n${render(`() => "ok"`)}`,
      "src/entry-client.ts": `import { secret } from "./entry-server";\nconsole.log(secret);\n`,
    });
    await expect(build(dir)).rejects.toThrow("gosolid[GS102]: the browser build imports the server-only module src/entry-server.ts from src/entry-client.ts.");
  });

  it("drops the root layout's Document, and what only it imports, from the browser build", async () => {
    const dir = app(
      {
        "src/shell.module.css": ".shell { color: blue }",
        "src/db.server.ts": `export const secret = "SECRET";\n`,
        "src/routes/layout.ts": [
          `import { Head, type DocumentProps } from "@lunarhue/gosolid/server";`,
          `import styles from "../shell.module.css";`,
          `import { secret } from "../db.server.ts";`,
          `export function Document(props: DocumentProps) {`,
          `  return [Head(), styles.shell, secret, props.children];`,
          `}`,
          `export default (props: { children: unknown }) => ["LAYOUT_MARKER", props.children];`,
          "",
        ].join("\n"),
        "src/routes/page.ts": `export default () => "home";\n`,
      },
      true,
    );
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).toContain("SECRET");
    const client = clientJs(dir);
    expect(client).toContain("LAYOUT_MARKER");
    expect(client).not.toContain("SECRET");
    expect(client).not.toContain("createServerEntry");
  }, 60_000);

  it("drops a .server import only Document reads when a string and a comment repeat its name (#301)", async () => {
    const dir = app(brandLayout(`// brand\nexport default (props: { children: unknown }) => ["brand", props.children];`), true);
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).toContain("SECRET");
    expect(clientJs(dir)).not.toContain("SECRET");
  }, 60_000);

  it("fails when the root layout itself reads Document's .server import (#301)", async () => {
    const dir = app(brandLayout(`export default (props: { children: unknown }) => [brand, props.children];`), true);
    await expect(build(dir, {}, source)).rejects.toThrow("gosolid[GS102]: the browser build imports the server-only module src/lib/brand.server.ts from src/routes/layout.ts.");
  }, 60_000);

  const globalsApp = (page: string): string =>
    app(
      {
        "src/geo.ts": `export const location = "Pier 4";\n`,
        "src/barrel.ts": `export { location } from "./geo";\n`,
        "src/routes/page.ts": page,
      },
      true,
    );

  it.each(["(window as unknown as { name: string }).name", "window!.name"])("fails on %s in a memo with ssrGlobals: error (#296)", async (read) => {
    const dir = globalsApp(`import { createMemo } from "solid-js";\nexport default () => createMemo(() => ${read});\n`);
    await expect(build(dir, { ssrGlobals: "error" }, source)).rejects.toThrow('browser global "window" is read inside the first function of createMemo()');
  }, 60_000);

  it("builds re-exports, loop bindings and isServer || guards with ssrGlobals: error (#298)", async () => {
    const dir = globalsApp(
      [
        `import { isServer } from "@solidjs/web";`,
        `import { location as place } from "../barrel";`,
        `const names: string[] = [];`,
        `for (const location of [place]) names.push(location);`,
        `const compact = names.length > 1;`,
        `const width = isServer || compact ? "server" : String(window.innerWidth);`,
        `export default () => [names, width];`,
        "",
      ].join("\n"),
    );
    await build(dir, { ssrGlobals: "error" }, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).toContain("Pier 4");
  }, 60_000);

  it("lets import type cross either way", async () => {
    const dir = app({
      "src/widget.client.ts": `export interface Widget { readonly name: string }\n${widget}`,
      "src/db.server.ts": `export interface Row { readonly id: string }\nexport const secret = "SECRET";\n`,
      "src/entry-server.ts": `import type { Widget } from "./widget.client.ts";\nconst w: Widget = { name: "w" };\n${render("() => w.name")}`,
      "src/entry-client.ts": `import type { Row } from "./db.server.ts";\nconst row: Row = { id: "r" };\nconsole.log(row);\n`,
    });
    await build(dir);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("WIDGET_MARKER");
    expect(clientJs(dir)).not.toContain("SECRET");
  });

  it("drops an if (!isServer) import of a *.client module from ssr.js", async () => {
    const dir = app(
      {
        "src/widget.client.ts": widget,
        "src/entry-server.ts": [
          `import { isServer } from "@solidjs/web";`,
          render(`async () => {\n  if (!isServer) {\n    const m = await import("./widget.client.ts");\n    return m.name;\n  }\n  return "server";\n}`),
        ].join("\n"),
        "src/entry-client.ts": `Object.assign(globalThis, { load: () => import("./widget.client.ts") });\n`,
      },
      true,
    );
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("WIDGET_MARKER");
    expect(clientJs(dir)).toContain("WIDGET_MARKER");
  }, 60_000);

  it("fails when a dynamic import of a *.client module survives into ssr.js", async () => {
    const dir = app({
      "src/widget.client.ts": widget,
      "src/entry-server.ts": render(`async () => (await import("./widget.client.ts")).name`),
      "src/entry-client.ts": `console.log("client");\n`,
    });
    await expect(build(dir)).rejects.toThrow("gosolid[GS101]: the server bundle imports the browser-only module src/widget.client.ts.");
  });

  it("keeps a clientOnly() loader's module out of ssr.js", async () => {
    const dir = app(
      {
        "src/widget.client.ts": widget,
        "src/entry-server.ts": [
          `import { clientOnly } from "@lunarhue/gosolid";`,
          `const Widget = clientOnly(() => import("./widget.client.ts"));`,
          render(`() => typeof Widget.preload`),
        ].join("\n"),
        "src/entry-client.ts": [
          `import { clientOnly } from "@lunarhue/gosolid";`,
          `export const Widget = clientOnly(() => import("./widget.client.ts"));`,
        ].join("\n"),
      },
      true,
    );
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("WIDGET_MARKER");
    expect(clientJs(dir)).toContain("WIDGET_MARKER");
  }, 60_000);

  it("leaves page.client out of ssr.js and takes its meta from the layouts", async () => {
    const dir = app(
      {
        "src/routes/layout.ts": `export const route = { meta: { auth: { session: "required" } } };\nexport default (props: { children: unknown }) => props.children;\n`,
        "src/routes/page.ts": `export default () => "home";\n`,
        "src/routes/terminal/page.client.ts": `export const route = { meta: { auth: "ignored" } };\n${widget}`,
        "src/entry-server.ts": [
          `import { routes } from "virtual:gosolid/routes";`,
          render(`() => routes.map((route) => route.id).join(",")`),
        ].join("\n"),
        "src/entry-client.ts": `import { routes } from "virtual:gosolid/routes";\nconsole.log(routes);\n`,
      },
      true,
    );
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("WIDGET_MARKER");
    expect(clientJs(dir)).toContain("WIDGET_MARKER");
    expect(JSON.parse(readFileSync(join(dir, "dist/routes.json"), "utf8"))).toMatchObject({
      routes: [
        { id: "/", meta: { auth: { session: "required" } } },
        { id: "/terminal", module: "src/routes/terminal/page.client.ts", meta: { auth: { session: "required" } }, data: {} },
      ],
    });
  }, 60_000);

  // A component whose module reads a browser global at import time, through a dependency of its own.
  const chart = {
    "src/chart-lib.ts": `export const width = window.innerWidth;\nexport const lib = "CHART_LIB_MARKER";\n`,
    "src/Chart.client.tsx": [
      `import { lib, width } from "./chart-lib";`,
      `export interface ChartProps { readonly label: string }`,
      `export const helper = "helper";`,
      `export default (props: ChartProps) => [lib, width, props.label].join(":");`,
      "",
    ].join("\n"),
  };
  const boundaryApp = (page: string, extra: Record<string, string> = {}): string => {
    return app(
      {
        ...chart,
        "src/view.ts": page,
        "src/entry-server.ts": `import * as view from "./view";\n${render("() => Object.keys(view)")}`,
        "src/entry-client.ts": `import * as view from "./view";\nObject.assign(globalThis, { view });\n`,
        ...extra,
      },
      true,
    );
  };
  it("turns a default import of a *.client.tsx component into a clientOnly boundary", async () => {
    const dir = boundaryApp(
      [
        `import Chart, { type ChartProps } from "./Chart.client";`,
        `const props: ChartProps = { label: "l" };`,
        `export const view = () => Chart(props);`,
        `export const preload = Chart.preload;`,
      ].join("\n"),
    );
    await build(dir, {}, source);
    const ssr = readFileSync(join(dir, "dist/ssr.js"), "utf8");
    expect(ssr).not.toContain("CHART_LIB_MARKER");
    expect(ssr).not.toContain("__gosolid_client_module");
    // In a chunk of its own, which the entry only loads on demand.
    expect(clientJs(dir)).toContain("CHART_LIB_MARKER");
    expect(entryJs(dir)).not.toBe("");
    expect(entryJs(dir)).not.toContain("CHART_LIB_MARKER");
    expect(readFileSync(join(dir, "src/Chart.d.client.ts"), "utf8")).toContain("ClientOnlyComponent");
  }, 60_000);

  it("shares one boundary between the modules that import a component, however they name it", async () => {
    const dir = boundaryApp(`import Chart from "./Chart.client";\nexport { Chart };\nexport const other = () => import("./other");\n`, {
      "src/other.ts": `import Same from "chart";\nimport { default as Extended } from "./Chart.client.tsx";\nimport Map from "./Map.client";\nexport { Same, Extended, Map };\n`,
      "src/Map.client.tsx": `export default () => "MAP_MARKER";\n`,
      "src/entry-client.ts": `import * as view from "./view";\nObject.assign(globalThis, { __shared: view });\n`,
    });
    await build(dir, {}, { ...source, resolve: { alias: { chart: join(dir, "src/Chart.client.tsx") } } });
    const assets = join(dir, "dist/client/assets");
    const entry = readdirSync(assets).find((file) => /^entry-client.*\.js$/.test(file)) ?? "";
    await import(/* @vite-ignore */ pathToFileURL(join(assets, entry)).href);
    // The entry above set it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { __shared: view } = globalThis as unknown as { __shared: { Chart: unknown; other: () => Promise<{ Same: unknown; Extended: unknown; Map: unknown }> } };
    Reflect.deleteProperty(globalThis, "__shared");
    const other = await view.other();
    expect(other.Same).toBe(view.Chart);
    expect(other.Extended).toBe(view.Chart);
    expect(other.Map).not.toBe(view.Chart);
    // Where the app is on this machine stays out of the build.
    expect(clientJs(dir)).not.toContain(dir);
    expect(readdirSync(assets).join()).not.toMatch(/gosolid|virtual/);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toMatch(/CHART_LIB_MARKER|MAP_MARKER/);
  }, 60_000);

  it("finds the component behind an alias, and through a barrel that exports the boundary", async () => {
    const dir = boundaryApp(`export { Chart } from "./barrel";\n`, {
      "src/barrel.ts": `import Chart from "chart";\nexport { Chart };\n`,
    });
    await build(dir, {}, { ...source, resolve: { alias: { chart: join(dir, "src/Chart.client.tsx") } } });
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("CHART_LIB_MARKER");
    expect(entryJs(dir)).not.toContain("CHART_LIB_MARKER");
    expect(clientJs(dir)).toContain("CHART_LIB_MARKER");
  }, 60_000);

  it("keeps plain imports between *.client modules and from the client entry", async () => {
    const dir = boundaryApp(`import Panel from "./Panel.client";\nexport { Panel };\n`, {
      "src/Panel.client.tsx": `import Chart, { helper } from "./Chart.client";\nexport default () => ["PANEL_MARKER", Chart({ label: helper })];\n`,
      "src/entry-client.ts": `import { Panel } from "./view";\nimport Direct from "./Direct.client";\nObject.assign(globalThis, { Panel, Direct });\n`,
      "src/Direct.client.tsx": `export default () => "DIRECT_MARKER";\n`,
    });
    await build(dir, {}, source);
    const chunks = readdirSync(join(dir, "dist/client/assets")).map((file) => readFileSync(join(dir, "dist/client/assets", file), "utf8"));
    const panel = chunks.find((code) => code.includes("PANEL_MARKER"));
    expect(panel).toContain("CHART_LIB_MARKER");
    expect(panel).not.toContain("import(");
    expect(entryJs(dir)).toContain("DIRECT_MARKER");
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toMatch(/PANEL_MARKER|CHART_LIB_MARKER/);
  }, 60_000);

  it("gives browser-only modules a static component with preload and without fallback", async () => {
    const dir = boundaryApp(`export const view = 1;\n`, {
      "src/Chart.client.tsx": `export default (props: object) => Object.keys(props);\n`,
      "src/Own.client.tsx": `export default (props: object) => Object.keys(props);\n`,
      // A cycle: each reads the other before one of them is initialized.
      "src/A.client.tsx": `import B from "./B.client";\nexport const early = B;\nexport default (props: { depth: number }): string => (props.depth === 0 ? "end" : "a" + B({ depth: props.depth - 1 }));\n`,
      "src/B.client.tsx": `import A from "./A.client";\nexport const early = A;\nexport default (props: { depth: number }): string => (props.depth === 0 ? "end" : "b" + A({ depth: props.depth - 1 }));\n`,
      "src/barrel.client.ts": `export { default as Barrel } from "./Chart.client";\n`,
      "src/Panel.client.tsx": `import Chart from "./Chart.client";\nimport Own from "./Own.client.tsx";\nexport default () => ({ chart: Chart({ label: "l", fallback: "f" }), own: Own({ label: "l", fallback: "f" }), ready: Chart.preload() });\n`,
      "src/entry-client.ts": [
        `import Panel from "./Panel.client";`,
        `import A from "./A.client";`,
        `import { Barrel } from "./barrel.client";`,
        `Object.assign(globalThis, { __boundary: { panel: Panel({ fallback: "f" }), ready: [Panel.preload(), Barrel.preload()], cycle: A({ depth: 3, fallback: "f" }) } });`,
      ].join("\n"),
    });
    await build(dir, {}, source);
    const assets = readdirSync(join(dir, "dist/client/assets")).filter((file) => file.endsWith(".js"));
    // One static graph, so nothing was split off to load later.
    expect(entryJs(dir)).not.toContain("import(");
    const entry = assets.find((file) => file.startsWith("entry-client"));
    await import(/* @vite-ignore */ pathToFileURL(join(dir, "dist/client/assets", entry ?? "")).href);
    // The entry above set it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { __boundary: result } = globalThis as unknown as {
      __boundary: { panel: { chart: string[]; own: string[]; ready: Promise<void> }; ready: Promise<void>[]; cycle: string };
    };
    expect(result.panel.chart).toEqual(["label"]);
    // With the extension the import is the component itself.
    expect(result.panel.own).toEqual(["label", "fallback"]);
    expect(result.cycle).toBe("abaend");
    await expect(Promise.all([result.panel.ready, ...result.ready])).resolves.toHaveLength(3);
    Reflect.deleteProperty(globalThis, "__boundary");
  }, 60_000);

  it("drops an if (!isServer) import of a *.client module that imports others", async () => {
    const dir = boundaryApp(
      `import { isServer } from "@solidjs/web";\nexport const load = async () => {\n  if (!isServer) return (await import("./Panel.client")).default;\n  return "server";\n};\n`,
      { "src/Panel.client.tsx": `import Chart from "./Chart.client";\nexport default () => Chart({ label: "p" });\n` },
    );
    await build(dir, {}, source);
    expect(readFileSync(join(dir, "dist/ssr.js"), "utf8")).not.toContain("CHART_LIB_MARKER");
  }, 60_000);

  it.each([
    ["a named import", `import { helper } from "./Chart.client";\nexport const view = helper;\n`, "Only a default import becomes"],
    ["a named import beside the default", `import Chart, { helper } from "./Chart.client";\nexport const view = [Chart, helper];\n`, "this one also takes named values"],
    ["a namespace import", `import * as chart from "./Chart.client";\nexport const view = chart;\n`, "not import * as"],
    ["a barrel", `export { default as Chart } from "./Chart.client";\n`, "A re-export doesn't become a clientOnly boundary"],
    ["export *", `export * from "./Chart.client";\n`, "A re-export doesn't become a clientOnly boundary"],
    ["a side-effect import", `import "./Chart.client";\nexport const view = 1;\n`, "An import for side effects has no component to render"],
  ])("explains why %s of a *.client.tsx module fails", async (_name, page, advice) => {
    const failed = build(boundaryApp(page), {}, source);
    await expect(failed).rejects.toThrow("gosolid[GS101]: the server bundle imports the browser-only module src/Chart.client.tsx from src/view.ts.");
    await expect(failed).rejects.toThrow(advice);
  }, 60_000);

  it("fails on a default import of a *.client.ts utility", async () => {
    const dir = boundaryApp(`import utility from "./utility.client";\nexport const view = utility;\n`, { "src/utility.client.ts": `export default "UTILITY";\n` });
    await expect(build(dir, {}, source)).rejects.toThrow("the browser-only module src/utility.client.ts from src/view.ts. Load it with clientOnly");
  }, 60_000);

  it("fails on a *.client.tsx import from a *.server module", async () => {
    const dir = boundaryApp(`export const view = 1;\n`, {
      "src/data.server.ts": `import Chart from "./Chart.client";\nexport const data = Chart;\n`,
      "src/entry-server.ts": `import { data } from "./data.server";\n${render("() => data")}`,
    });
    await expect(build(dir, {}, source)).rejects.toThrow("the browser-only module src/Chart.client.tsx from src/data.server.ts.");
  }, 60_000);

  it("leaves the import alone with clientBoundaries: false", async () => {
    const dir = boundaryApp(`import Chart from "./Chart.client";\nexport const view = Chart;\n`);
    await expect(build(dir, { clientBoundaries: false }, source)).rejects.toThrow("gosolid[GS101]");
    expect(existsSync(join(dir, "src/Chart.d.client.ts"))).toBe(false);
  }, 60_000);
});
