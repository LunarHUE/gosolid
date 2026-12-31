// Production builds of small apps, checked through what the server bundle
// links and what lands in dist/client.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { createBuilder, defaultClientConditions, type InlineConfig, type Plugin, type Rolldown, type ViteBuilder } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { gosolid, type GoSolidPluginOptions } from "./index.js";
import type { ClientAssets } from "./virtual.js";

// Inside the package, so the app resolves @solidjs/web and @lunarhue/gosolid.
const packageDir = fileURLToPath(new URL("..", import.meta.url));

const entryServer = `
import assets from "virtual:gosolid/assets";
import { routes } from "virtual:gosolid/routes";
import * as layout from "./routes/layout.ts";
Object.assign(globalThis, { assets, routes, documentOf: () => JSON.stringify(layout.Document?.({})) });
`;
const layout = `import "../layout.css";\nexport default (props: { children: unknown }) => props.children;\n`;
const icon = (name: string): string => `<svg xmlns="http://www.w3.org/2000/svg"><!-- ${name} ${"x".repeat(6000)} --></svg>`;

// A root layout whose Document returns what `name` from `source` does.
const documentWith = (name: string, source: string): string => `import { ${name} } from "${source}";\n${layout}export const Document = () => ${name}();\n`;

// A module whose `shell` gives the icon in `svg`.
const shellWith = (svg: string, secret: string): string => `import icon from "${svg}?url";\nexport const shell = () => ({ icon, secret: "${secret}" });\n`;

// A module that exports a function named `name` and is styled by `name`.css, after `imports`.
const lib = (name: string, color: string, imports = ""): Record<string, string> => ({
  [`src/lib/${name}.css`]: `.btn { color: ${color} }`,
  [`src/lib/${name}.ts`]: `${imports}import "./${name}.css";\nexport const ${name} = (label: string) => ["${name}", label];\n`,
});

// A page that imports the `lib` modules `names`, in that order.
const pageOf = (...names: string[]): string =>
  `${names.map((name) => `import { ${name} } from "../../lib/${name}.ts";\n`).join("")}export default () => [${names.map((name) => `${name}("x")`).join(", ")}];\n`;

const isBrowser = (context: Rolldown.PluginContext): boolean => context.environment.name === "client";

// A plugin that knows what `id` names only after its buildStart, which runs before the search for Document's files.
const latePath = (id: string, file: string): Plugin => {
  const known = new Map<string, string>();
  return {
    name: "test:late-path",
    enforce: "pre",
    buildStart: { order: "pre", handler: () => void known.set(id, file) },
    resolveId: (source) => known.get(source),
  };
};

// The colors `css` sets, in order.
const colors = (css: string): string[] => [...css.matchAll(/[^-]color:\s*([^;}\s]+)/g)].map((match) => match[1] ?? "");

interface Built {
  readonly assets: ClientAssets;
  /** What the server's Document renders. */
  readonly document: Record<string, string>;
  /** The contents of the file a server-rendered URL names, or undefined when it is a 404. */
  readonly get: (url: string | undefined) => string | undefined;
  /** The CSS a cold load of `route` links, in order. */
  readonly cascade: (route: string) => string;
  readonly js: string;
  readonly files: readonly string[];
}

// The names of the SVG files in dist/client, without their hashes.
const svgs = (app: Built): string[] => app.files.filter((name) => name.endsWith(".svg")).map((name) => name.replace(/-.*/, ""));

// Everything Document renders exists, and "/" is styled by it once.
const complete = (app: Built): void => {
  expect(app.get(app.document["icon"])).toContain("ICON");
  const css = app.cascade("/");
  expect(css).toContain(`.${app.document["body"]}{`);
  expect(css.split(`.${app.document["body"]}{`)).toHaveLength(2);
  const background = /url\(["']?([^"')]+)/.exec(css)?.[1];
  expect(app.get(background)).toContain("BACKGROUND");
  expect(app.js).not.toContain("createServerEntry");
};

describe("production CSS and assets", { timeout: 60_000 }, () => {
  let root = "";
  afterEach(() => {
    if (root !== "") rmSync(root, { recursive: true, force: true });
    root = "";
  });

  const srcAlias = (): InlineConfig => ({ resolve: { alias: { "@": join(root, "src") } } });

  const build = async (files: Record<string, string>, settings: InlineConfig | (() => InlineConfig) = {}, options: GoSolidPluginOptions = {}, run = (builder: ViteBuilder): Promise<unknown> => builder.buildApp()): Promise<Built> => {
    root = mkdtempSync(join(packageDir, ".build-css-"));
    for (const [file, content] of Object.entries({ "src/layout.css": ".btn { color: blue }", "src/routes/layout.ts": layout, "src/entry-server.ts": entryServer, ...files })) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    // A config that names the app's folder is made once there is one.
    const config = typeof settings === "function" ? settings() : settings;
    const builder = await createBuilder({
      root,
      configFile: false,
      logLevel: "silent",
      environments: {
        client: { resolve: { conditions: ["@lunarhue/source", ...defaultClientConditions] } },
        ssr: { resolve: { conditions: ["@lunarhue/source"] } },
      },
      ...config,
      plugins: [gosolid({ ssrEntry: "src/entry-server.ts", ...options }), config.plugins],
    });
    await run(builder);
    const client = join(root, "dist/client");
    const context: { assets?: ClientAssets; documentOf?: () => string | undefined } = {};
    runInNewContext(readFileSync(join(root, "dist/ssr.js"), "utf8"), context);
    const { assets } = context;
    if (assets === undefined) throw new Error("ssr.js set no assets");
    const get = (url: string | undefined): string | undefined => {
      const file = join(client, (url ?? "missing").replace(config.base ?? "/_client/", ""));
      return existsSync(file) ? readFileSync(file, "utf8") : undefined;
    };
    const names = readdirSync(join(client, "assets"));
    return {
      assets,
      // The fixture's Document returns an object of strings.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      document: JSON.parse(context.documentOf?.() ?? "{}") as Record<string, string>,
      get,
      cascade: (route) => [...assets.css, ...(assets.routes[route]?.css ?? [])].map((url) => get(url) ?? `404 ${url}`).join("\n"),
      js: names.filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(client, "assets", name), "utf8")).join("\n"),
      files: names,
    };
  };

  // Every route imports tokens.css first. Only /a and /b use the button.
  const shared = {
    "src/lib/button.css": ".btn { color: red }",
    "src/lib/button.ts": `import "./button.css";\nexport const button = (label: string) => ["BUTTON", label];\n`,
    "src/lib/tokens.css": ".btn { color: gray }",
    "src/routes/a/a.css": ".btn { color: green }",
    "src/routes/a/page.ts": `import "../../lib/tokens.css";\nimport { button } from "../../lib/button.ts";\nimport "./a.css";\nexport default () => button("a");\n`,
    "src/routes/b/page.ts": `import "../../lib/tokens.css";\nimport { button } from "../../lib/button.ts";\nexport default () => button("b");\n`,
    "src/routes/c/c.css": ".btn { color: purple }",
    "src/routes/c/page.ts": `import "../../lib/tokens.css";\nimport "./c.css";\nexport default () => "c";\n`,
  };

  it("links shared CSS before the page's own, in import order", async () => {
    const app = await build(shared);
    expect(colors(app.cascade("/a"))).toEqual(["#00f", "gray", "red", "green"]);
    expect(colors(app.cascade("/b"))).toEqual(["#00f", "gray", "red"]);
    expect(colors(app.cascade("/c"))).toEqual(["#00f", "gray", "purple"]);
    for (const { css } of Object.values(app.assets.routes)) expect(new Set(css).size).toBe(css.length);
  });

  it("follows each page's own import order, through chunks that import others", async () => {
    // Every import is shared, so each lib module is a chunk. The names sort in no import order.
    const app = await build({
      ...lib("zeta", "red"),
      ...lib("alpha", "green"),
      ...lib("mid", "purple"),
      ...lib("outer", "orange", `import { mid } from "./mid.ts";\nexport const inner = mid("inner");\n`),
      "src/routes/a/page.ts": pageOf("zeta", "outer", "alpha"),
      "src/routes/b/page.ts": pageOf("zeta", "alpha"),
      "src/routes/c/page.ts": pageOf("outer", "alpha"),
      "src/routes/d/page.ts": pageOf("mid"),
    });
    expect(colors(app.cascade("/a"))).toEqual(["#00f", "red", "purple", "orange", "green"]);
    expect(colors(app.cascade("/b"))).toEqual(["#00f", "red", "green"]);
    expect(colors(app.cascade("/c"))).toEqual(["#00f", "purple", "orange", "green"]);
    expect(colors(app.cascade("/d"))).toEqual(["#00f", "purple"]);
  });

  it("preloads stylesheets in the same order on a client navigation", async () => {
    const app = await build(shared);
    const listed = /m\.f=(\[[^\]]*\])/.exec(app.js)?.[1];
    const deps = (listed ?? "").split('"').filter((_, i) => i % 2 === 1);
    const loads = [...app.js.matchAll(/__vite__mapDeps\(\[([\d,]+)\]\)/g)].map((match) =>
      (match[1] ?? "").split(",").map((i) => deps[Number(i)] ?? "").filter((file) => file.endsWith(".css")),
    );
    const orders = loads.map((files) => colors(files.map((file) => app.get(file) ?? "").join("\n")));
    expect(orders).toContainEqual(["gray", "red", "green"]);
    expect(orders).toContainEqual(["gray", "red"]);
    expect(orders).toContainEqual(["gray", "purple"]);
  });

  it("links a stylesheet the layout and pages share once", async () => {
    const app = await build({ ...shared, "src/routes/layout.ts": `import "../lib/tokens.css";\n${layout}` });
    expect(colors(app.cascade("/a"))).toEqual(["gray", "#00f", "red", "green"]);
    expect(colors(app.cascade("/c"))).toEqual(["gray", "#00f", "purple"]);
  });

  it("links the one stylesheet of cssCodeSplit: false on every route", async () => {
    const app = await build(
      { ...shared, "src/layout.css": ".layout-only { top: 0 }", "src/routes/a/a.css": ".page-only { top: 1px }" },
      { build: { cssCodeSplit: false } },
    );
    expect(app.files.filter((file) => file.endsWith(".css"))).toHaveLength(1);
    expect(app.assets.css).toHaveLength(1);
    expect(app.assets.routes["/a"]?.css).toEqual([]);
    for (const route of ["/a", "/c"]) {
      const css = app.cascade(route);
      for (const rule of [".layout-only{", ".page-only{"]) expect(css).toContain(rule);
    }
  });

  it("links nothing with cssCodeSplit: false and no CSS", async () => {
    const app = await build(
      { "src/routes/layout.ts": `export default (props: { children: unknown }) => props.children;\n`, "src/routes/page.ts": `export default () => "home";\n` },
      { build: { cssCodeSplit: false } },
    );
    expect(app.assets.css).toEqual([]);
  });

  describe("only the root layout's Document", () => {
    const files = {
      "src/document.module.css": ".body { background: url(./bg.svg); color: navy }",
      "src/bg.svg": icon("BACKGROUND"),
      "src/icon.svg": icon("ICON"),
      "src/print.css": "p { color: black }",
      "src/theme.css": "html { color: teal }",
      "src/routes/page.ts": `export default () => "home";\n`,
    };
    const head = `import { Head } from "@lunarhue/gosolid/server";\n`;
    it.each([true, false])("emits its CSS modules, assets and stylesheet URLs with cssCodeSplit: %s", async (cssCodeSplit) => {
      const app = await build(
        {
          ...files,
          "src/routes/layout.ts": `${head}import styles from "../document.module.css";\nimport icon from "../icon.svg?url";\nimport print from "../print.css?url";\n${layout}export function Document() { return { head: typeof Head, body: styles.body, icon, print }; }\n`,
        },
        { build: { cssCodeSplit } },
      );
      complete(app);
      expect(app.get(app.document["print"])).toContain("p{");
      expect(app.cascade("/")).not.toContain("p{");
    });

    it("follows helpers, barrels and constants to them", async () => {
      const app = await build({
        ...files,
        "src/ui/index.ts": `export { Shell } from "./shell.ts";\nexport { Unused } from "./unused.ts";\nexport const nav = () => "NAV";\n`,
        "src/ui/shell.ts": `import "../theme.css";\nimport styles from "../document.module.css";\nimport icon from "../icon.svg";\nexport const Shell = () => ({ body: styles.body, icon });\n`,
        "src/ui/unused.module.css": ".unused { color: orange }",
        "src/ui/unused.ts": `import styles from "./unused.module.css";\nexport const Unused = () => styles.unused;\n`,
        "src/routes/layout.ts": `import { nav, Shell } from "../ui/index.ts";\nimport "../layout.css";\nconst shell = () => Shell();\nexport const Document = () => shell();\nexport default (props: { children: unknown }) => [nav(), props.children];\n`,
      });
      complete(app);
      expect(app.js).toContain("NAV");
      // In import order, and without what Document doesn't render.
      expect(colors(app.cascade("/"))).toEqual(["teal", "navy", "#00f"]);
    });

    it("links them on every route when a page uses them too", async () => {
      const app = await build({
        ...files,
        "src/routes/page.ts": `import styles from "../document.module.css";\nimport icon from "../icon.svg?url";\nexport default () => [styles.body, icon];\n`,
        "src/routes/about/page.ts": `export default () => "about";\n`,
        "src/routes/layout.ts": `import styles from "../document.module.css";\nimport icon from "../icon.svg?url";\n${layout}export const Document = () => ({ body: styles.body, icon });\n`,
      });
      complete(app);
      expect(app.cascade("/about")).toContain(`.${app.document["body"]}{`);
    });

    it("leaves out what the browser can't load and what Document doesn't use", async () => {
      const app = await build({
        ...files,
        "src/shell.server.ts": `import icon from "./icon.svg?url";\nimport "./theme.css";\nexport const secret = "SECRET";\nexport { icon };\n`,
        "src/routes/layout.ts": `import { icon, secret } from "../shell.server.ts";\nimport type { Styles } from "../types.ts";\n${layout}export const Document = (props: Styles) => ({ icon, secret });\n`,
        "src/types.ts": `import "./theme.css";\nexport interface Styles { readonly body?: string }\n`,
      });
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
      expect(colors(app.cascade("/"))).toEqual(["#00f"]);
    });

    describe("through import.meta.glob (#405)", () => {
      const globbed = {
        ...files,
        "src/routes/icons/a.svg": icon("INLINE A"),
        "src/routes/icons/b.svg": icon("INLINE B"),
        "src/ui/icons/banner.svg": icon("BANNER"),
        "src/ui/unused/unused.svg": icon("UNUSED"),
      };
      const eager = `{ eager: true, import: "default" }`;

      it("emits the assets of a call inside Document", async () => {
        const app = await build({
          ...globbed,
          "src/routes/layout.ts": `${head}${layout}export function Document() {\n  const icons = import.meta.glob<string>("./icons/*.svg", {\n    eager: true,\n    import: "default",\n  });\n  return { head: typeof Head, a: icons["./icons/a.svg"], b: icons["./icons/b.svg"] };\n}\n`,
        });
        expect(app.get(app.document["a"])).toContain("INLINE A");
        expect(app.get(app.document["b"])).toContain("INLINE B");
        expect(app.js).not.toContain("createServerEntry");
      });

      it("emits the assets of a component only Document renders, and not those it leaves out", async () => {
        const app = await build({
          ...globbed,
          "src/ui/banner.ts": `const icons = import.meta.glob<string>("./icons/*.svg", ${eager});\nconst unused = import.meta.glob<string>("./unused/*.svg", ${eager});\nexport const Banner = () => ({ icon: icons["./icons/banner.svg"] });\nexport const Unused = () => unused;\n`,
          "src/routes/layout.ts": documentWith("Banner", "../ui/banner.ts"),
        });
        expect(app.get(app.document["icon"])).toContain("BANNER");
        expect(svgs(app)).toEqual(["banner"]);
      });

      it.each([
        ["a root-relative pattern", `"/src/ui/icons/*.svg", ${eager}`],
        ["an alias", `"@/ui/icons/*.svg", ${eager}`],
        ["a base", `"./*.svg", { eager: true, import: "default", base: "/src/ui/icons" }`],
        ["a query", `"../ui/icons/*.svg", { eager: true, import: "default", query: "?url" }`],
        ["negated patterns", `["../ui/**/*.svg", "!**/unused/**"], ${eager}`],
      ])("matches %s as Vite does", async (_, args) => {
        const app = await build(
          { ...globbed, "src/routes/layout.ts": `${head}${layout}export const Document = () => ({ head: typeof Head, icon: Object.values(import.meta.glob<string>(${args}))[0] });\n` },
          srcAlias,
        );
        expect(app.get(app.document["icon"])).toContain("BANNER");
        expect(svgs(app)).toEqual(["banner"]);
      });

      it("follows the modules it matches to their CSS and assets", async () => {
        const app = await build({
          ...files,
          "src/ui/parts/shell.ts": `import styles from "../../document.module.css";\nimport icon from "../../icon.svg";\nexport const Shell = () => ({ body: styles.body, icon });\n`,
          "src/ui/shell.ts": `const parts = import.meta.glob<() => object>("./parts/*.ts", { eager: true, import: "Shell" });\nexport const shell = () => parts["./parts/shell.ts"]?.();\n`,
          "src/routes/layout.ts": documentWith("shell", "../ui/shell.ts"),
        });
        complete(app);
        expect(svgs(app)).toEqual(["bg", "icon"]);
      });

      it("links the stylesheets it matches in Vite's order, and nothing for a lazy call", async () => {
        const names = ["a", "b", "c", "d", "e", "f"];
        const app = await build({
          ...globbed,
          ...Object.fromEntries(names.map((name, i) => [`src/ui/css/${name}.css`, `.${name} { color: #10203${i} }`])),
          "src/ui/shell.css": ".shell { color: teal }",
          "src/ui/shell.ts": `import "./shell.css";\nconst sheets = import.meta.glob("./css/*.css", { eager: true });\nconst lazy = import.meta.glob("./unused/*.svg");\nexport const shell = () => ({ sheets: Object.keys(sheets).length, lazy: Object.keys(lazy).length });\n`,
          "src/routes/layout.ts": documentWith("shell", "../ui/shell.ts"),
        });
        expect(colors(app.cascade("/"))).toEqual([...names.map((_, i) => `#10203${i}`), "teal", "#00f"]);
        expect(svgs(app)).toEqual([]);
      });
    });

    // An app's own path resolver, which starts over with the path it found.
    const paths = {
      name: "test:paths",
      enforce: "pre" as const,
      async resolveId(this: Rolldown.PluginContext, id: string, importer: string | undefined) {
        return id.startsWith("@/") ? this.resolve(join(root, "src", id.slice(2)), importer, { skipSelf: true }) : undefined;
      },
    };
    const server = {
      ...files,
      "src/shell.server.ts": `import icon from "@/icon.svg?url";\nimport "./theme.css";\nexport const shell = () => ({ icon, secret: "SECRET" });\n`,
      "src/helper.ts": `import { shell } from "@/shell.server";\nexport const helper = () => shell();\n`,
    };

    it.each([
      ["an alias", "directly", srcAlias, documentWith("shell", "@/shell.server")],
      ["an alias", "through a helper", srcAlias, documentWith("helper", "@/helper")],
      ["a plugin", "directly", () => ({ plugins: [paths] }), documentWith("shell", "@/shell.server.ts")],
    ])("emits the assets of a *.server module %s finds, imported %s", async (_by, _how, config, source) => {
      const app = await build({ ...server, "src/routes/layout.ts": source }, config);
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
      expect(colors(app.cascade("/"))).toEqual(["#00f"]);
    });

    it("still refuses a *.server module the browser imports through an alias", async () => {
      const page = `import { helper } from "@/helper";\nexport default () => helper();\n`;
      await expect(build({ ...server, "src/routes/layout.ts": documentWith("helper", "@/helper"), "src/routes/page.ts": page }, srcAlias)).rejects.toThrow(
        /GS102\]: the browser build imports the server-only module src\/shell\.server\.ts from src\/helper\.ts/,
      );
    });

    // A package whose server code has assets of its own.
    const packageWith = (exports: unknown): Record<string, string> => ({
      ...files,
      "node_modules/shell/package.json": JSON.stringify({ name: "shell", type: "module", sideEffects: ["*.css"], exports }),
      "node_modules/shell/worker.js": `import "./unused.js";\nimport icon from "./icon.svg?url";\nexport const shell = () => ({ icon, secret: "SECRET" });\n`,
      "node_modules/shell/unused.js": `import "./unused.css";\n`,
      "node_modules/shell/unused.css": "p { color: orange }",
      "node_modules/shell/icon.svg": icon("ICON"),
      "node_modules/shell/browser.js": `import icon from "./browser.svg?url";\nexport const shell = () => ({ icon });\n`,
      "node_modules/shell/browser.svg": icon("BROWSER"),
    });

    it.each([
      ["only the server can import", { worker: "./worker.js" }],
      ["has other code for the browser", { worker: "./worker.js", browser: "./browser.js" }],
    ])("emits the assets of a package that %s", async (_what, condition) => {
      const app = await build({ ...packageWith({ ".": condition }), "src/routes/layout.ts": documentWith("shell", "shell") });
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
      expect(app.files.some((file) => file.startsWith("browser"))).toBe(false);
      expect(colors(app.cascade("/"))).toEqual(["#00f"]);
    });

    // The server file imports ./effects.js only to run it, and that links theme.css.
    const mapped = (browser: unknown, sideEffects?: unknown): Record<string, string> => ({
      ...packageWith(undefined),
      "node_modules/shell/package.json": JSON.stringify({ name: "shell", type: "module", main: "./index.js", browser, sideEffects }),
      "node_modules/shell/index.js": `import "./effects.js";\nexport { shell } from "./worker.js";\n`,
      "node_modules/shell/worker.js": `import icon from "./icon.svg?url";\nexport const shell = () => ({ icon, secret: "SECRET" });\n`,
      "node_modules/shell/effects.js": `import "./theme.css";\nglobalThis.effects = "SECRET";\n`,
      "node_modules/shell/theme.css": "html { color: teal }",
    });

    it.each([
      ["its entry", { "./index.js": "./browser.js" }],
      ["an inner module", { "./worker.js": "./browser.js" }],
      ["nothing instead of its entry", { "./index.js": false }],
      ["nothing instead of an inner module", { "./worker.js": false }],
    ])("emits the server's assets of a package whose browser map swaps %s", async (_what, browser) => {
      const app = await build({ ...mapped(browser), "src/routes/layout.ts": documentWith("shell", "shell") });
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
      expect(app.files.some((file) => file.startsWith("browser"))).toBe(false);
      expect(colors(app.cascade("/"))).toEqual(["teal", "#00f"]);
    });

    it.each([
      ["the server's", ["./effects.js", "*.css"], ["teal", "#00f"]],
      ["the browser's", ["./browser.js", "*.css"], ["#00f"]],
      ["neither", false, ["#00f"]],
    ])("follows a swapped module when %s file is listed in sideEffects", async (_whose, sideEffects, expected) => {
      const app = await build({ ...mapped({ "./effects.js": "./browser.js" }, sideEffects), "src/routes/layout.ts": documentWith("shell", "shell") });
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(colors(app.cascade("/"))).toEqual(expected);
    });

    it("keeps a package's browser code in a page beside the server's in Document", async () => {
      const page = `import { shell } from "shell";\nexport default () => shell().icon;\n`;
      const app = await build({ ...mapped({ "./worker.js": "./browser.js" }), "src/routes/layout.ts": documentWith("shell", "shell"), "src/routes/page.ts": page });
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.files.some((file) => file.startsWith("browser"))).toBe(true);
    });

    it.each([
      ["an installed package", "shell"],
      ["a relative path", "../shell.ts"],
    ])("emits the assets of the module a plugin puts in place of %s", async (_what, source) => {
      const plugin = {
        name: "test:replace",
        enforce: "pre" as const,
        resolveId: (id: string) => (id === source ? join(root, "src/custom.server.ts") : undefined),
      };
      const app = await build(
        {
          ...packageWith("./browser.js"),
          "src/shell.ts": `import icon from "./unused.svg?url";\nexport const shell = () => ({ icon });\n`,
          "src/unused.svg": icon("UNUSED"),
          "src/custom.server.ts": `import icon from "./icon.svg?url";\nexport const shell = () => ({ icon, secret: "SECRET" });\n`,
          "src/routes/layout.ts": documentWith("shell", source),
        },
        { plugins: [plugin] },
      );
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
      expect(app.files.filter((file) => file.endsWith(".svg"))).toHaveLength(1);
    });

    it.each([
      ["a file", "../shell.ts"],
      ["a package", "shell"],
    ])("emits the server's assets when a plugin stubs %s for the browser", async (_what, source) => {
      const stub: Plugin = {
        name: "test:stub",
        enforce: "pre",
        resolveId(id) {
          return id === source && isBrowser(this) ? "\0stub" : undefined;
        },
        load: (id) => (id === "\0stub" ? "export const shell = () => null;" : undefined),
      };
      const app = await build(
        { ...packageWith("./worker.js"), "src/shell.ts": shellWith("./icon.svg", "SECRET"), "src/routes/layout.ts": documentWith("shell", source) },
        { plugins: [stub] },
      );
      expect(app.document["secret"]).toBe("SECRET");
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
    });

    it.each([
      ["the browser", "client", "ICON"],
      ["the server", "ssr", "OTHER"],
    ])("emits the server's assets when a plugin replaces a file for %s only", async (_where, name, expected) => {
      const swap: Plugin = {
        name: "test:swap",
        enforce: "pre",
        resolveId(id) {
          return id === "../shell.ts" && this.environment.name === name ? join(root, "src/other.ts") : undefined;
        },
      };
      const app = await build(
        {
          ...files,
          "src/shell.ts": shellWith("./icon.svg", "FIRST"),
          "src/other.ts": shellWith("./other.svg", "SECOND"),
          "src/other.svg": icon("OTHER"),
          "src/routes/layout.ts": documentWith("shell", "../shell.ts"),
        },
        { plugins: [swap] },
      );
      expect(app.get(app.document["icon"])).toContain(expected);
      expect(app.files.filter((file) => file.endsWith(".svg"))).toHaveLength(1);
    });

    it("emits the server's assets when a plugin reads build.ssr", async () => {
      // From a config file, so that each environment gets a plugin of its own.
      const configFile = `export default () => { let server = false; return { plugins: [{
  name: "test:build-ssr",
  enforce: "pre",
  configResolved(config) { server = Boolean(config.build.ssr); },
  resolveId: (id) => (id === "~shell" ? new URL(server ? "src/shell.ts" : "src/other.ts", import.meta.url).pathname : undefined),
}] }; };
`;
      const app = await build(
        {
          ...files,
          "vite.config.mjs": configFile,
          "src/shell.ts": shellWith("./icon.svg", "SECRET"),
          "src/other.ts": `export const shell = () => null;\n`,
          "src/routes/layout.ts": documentWith("shell", "~shell"),
        },
        () => ({ configFile: join(root, "vite.config.mjs") }),
      );
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
    });

    it("emits the server's assets when a plugin forwards its own name to a package", async () => {
      const forward: Plugin = {
        name: "test:forward",
        enforce: "pre",
        resolveId(id, importer) {
          return id === "~shell" ? this.resolve("shell", importer, { skipSelf: true }) : undefined;
        },
      };
      const app = await build(
        { ...packageWith({ ".": { worker: "./worker.js", browser: "./browser.js" } }), "src/routes/layout.ts": documentWith("shell", "~shell") },
        { plugins: [forward] },
      );
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.files.some((file) => file.startsWith("browser"))).toBe(false);
    });

    it("emits the assets of the file a plugin picks although it is the browser's default", async () => {
      const app = await build(
        { ...packageWith({ ".": { worker: "./worker.js", browser: "./browser.js" } }), "src/routes/layout.ts": documentWith("shell", "shell") },
        () => ({ plugins: [{ name: "test:pick", enforce: "pre", resolveId: (id: string) => (id === "shell" ? join(root, "node_modules/shell/browser.js") : undefined) }] }),
      );
      expect(app.get(app.document["icon"])).toContain("BROWSER");
    });

    it("runs no hook but resolveId of the server's plugins, and each build's other hooks once", async () => {
      const calls: string[] = [];
      const note = (hook: string) =>
        function (this: { readonly environment: { readonly name: string } }): undefined {
          calls.push(`${this.environment.name} ${hook}`);
          return undefined;
        };
      const app = await build(
        { ...files, "src/shell.ts": shellWith("./icon.svg", "SECRET"), "src/routes/layout.ts": documentWith("shell", "../shell.ts") },
        { plugins: [{ name: "test:calls", options: note("options"), buildStart: note("buildStart"), buildEnd: note("buildEnd"), generateBundle: note("generateBundle"), closeBundle: note("closeBundle") }] },
      );
      expect(app.get(app.document["icon"])).toContain("ICON");
      // Before the server that makes routes.json starts, in the ssr build's writeBundle.
      expect(calls.slice(0, 9)).toEqual([
        ...["options", "buildStart", "buildEnd", "generateBundle", "closeBundle"].map((hook) => `client ${hook}`),
        ...["options", "buildStart", "buildEnd", "generateBundle"].map((hook) => `ssr ${hook}`),
      ]);
    });

    it("finds what a plugin resolves only once its build has started", async () => {
      // Each environment has a copy of its own.
      const copies = new Map<string, Plugin>();
      const perEnvironment: Plugin = {
        name: "test:copies",
        enforce: "pre",
        applyToEnvironment({ name }) {
          const copy = copies.get(name) ?? latePath("~shell", join(root, "src/shell.server.ts"));
          copies.set(name, copy);
          return copy;
        },
      };
      const app = await build(
        { ...files, "src/shell.server.ts": shellWith("./icon.svg", "SECRET"), "src/routes/layout.ts": documentWith("shell", "~shell") },
        { plugins: [perEnvironment] },
      );
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.js).not.toContain("SECRET");
    });

    it("emits the server's icon and stylesheet of a package whose browser map swaps them", async () => {
      const browser = { "./icon.svg": "./browser.svg", "./theme.css": "./other.css" };
      const app = await build({ ...mapped(browser), "node_modules/shell/other.css": "html { color: pink }", "src/routes/layout.ts": documentWith("shell", "shell") });
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(app.files.some((file) => file.startsWith("browser"))).toBe(false);
      expect(colors(app.cascade("/"))).toEqual(["teal", "#00f"]);
    });

    it.each([
      ["leaves out", false, ["#00f"]],
      ["links", true, ["orange", "#00f"]],
    ])("%s the CSS of a package with sideEffects: %s above dist/package.json", async (_what, sideEffects, expected) => {
      const app = await build({
        ...files,
        "node_modules/side/package.json": JSON.stringify({ name: "side", sideEffects, exports: { worker: "./dist/worker.js", browser: "./dist/browser.js" } }),
        "node_modules/side/dist/package.json": `{ "type": "module" }`,
        "node_modules/side/dist/worker.js": `import "./side.css";\nglobalThis.side = 1;\n`,
        "node_modules/side/dist/browser.js": "globalThis.side = 2;\n",
        "node_modules/side/dist/side.css": "p { color: orange }",
        "src/shell.ts": `import "side";\n${shellWith("./icon.svg", "SECRET")}`,
        "src/routes/layout.ts": documentWith("shell", "../shell.ts"),
      });
      expect(app.get(app.document["icon"])).toContain("ICON");
      expect(colors(app.cascade("/"))).toEqual(expected);
    });

    it("emits them when a script builds the environments itself", async () => {
      const source = { ...files, "src/shell.ts": shellWith("./icon.svg", "SECRET"), "src/routes/layout.ts": documentWith("shell", "../shell.ts") };
      const app = await build(source, {}, {}, async (builder) => {
        for (const environment of Object.values(builder.environments)) await builder.build(environment);
      });
      expect(app.get(app.document["icon"])).toContain("ICON");
    });

    it("still refuses a package only the server can import in a page", async () => {
      const page = `import { shell } from "shell";\nexport default () => shell();\n`;
      const app = build({ ...packageWith({ ".": { worker: "./worker.js" } }), "src/routes/layout.ts": documentWith("shell", "shell"), "src/routes/page.ts": page });
      await expect(app).rejects.toThrow(/"\." is not exported under the conditions/);
    });
  });
});
