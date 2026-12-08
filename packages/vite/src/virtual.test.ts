import { describe, expect, it } from "vitest";
import { routesFromFiles } from "./routes.js";
import {
  buildAssets,
  devAssets,
  devAssetsModule,
  devStyles,
  devStyleUrl,
  entryClientModule,
  entryServerModule,
  fillDevAssets,
  routesModule,
  type DevStyleGraph,
  type ViteManifest,
} from "./virtual.js";

const scanned = routesFromFiles(
  ["layout.tsx", "not-found.tsx", "error.tsx", "(public)/page.tsx", "(authed)/layout.tsx", "(authed)/machines/[id]/page.tsx"],
  "src/routes",
);
const path = (module: string): string => `/app/${module}`;

describe("routesModule", () => {
  it("imports each module lazily for the browser, once", () => {
    const code = routesModule(scanned, path, true);
    expect(code).toContain(`const m0 = () => import("/app/src/routes/layout.tsx");`);
    expect(code.match(/import\("\/app\/src\/routes\/layout\.tsx"\)/g)).toHaveLength(1);
    expect(code).toContain(
      `{ id: "/machines/[id]", path: "/machines/{id}", layouts: [m0, m3], layoutIds: ["src/routes/layout.tsx", "src/routes/(authed)/layout.tsx"], errors: [m1], errorLevels: [1], page: m4 },`,
    );
    expect(code).toContain(`{ id: "not-found", path: "/_not-found", layouts: [m0], layoutIds: ["src/routes/layout.tsx"], errors: [m1], errorLevels: [1], page: m5 },`);
  });

  it("marks an optional catch-all route", () => {
    const code = routesModule(routesFromFiles(["docs/[[...slug]]/page.tsx"], "src/routes"), path, false);
    expect(code).toContain(
      `{ id: "/docs/[[...slug]]", path: "/docs/{slug...}", optionalSplat: true, layouts: [], layoutIds: [], errors: [], errorLevels: [], page: m0 },`,
    );
  });

  it("imports each module statically for the server bundle", () => {
    const code = routesModule(scanned, path, false);
    expect(code).toContain(`import * as m0 from "/app/src/routes/layout.tsx";`);
    expect(code).not.toContain("import(");
  });
});

describe("routesModule with page.client", () => {
  const client = routesFromFiles(["layout.tsx", "page.tsx", "term/page.client.tsx"], "src/routes");

  it("wraps the page in clientOnly for the browser", () => {
    const code = routesModule(client, path, true);
    expect(code).toContain(`import { clientOnly as __clientOnly } from "@lunarhue/gosolid";`);
    expect(code).toContain(
      `const m2 = () => import("/app/src/routes/term/page.client.tsx").then(async (m) => { const page = __clientOnly(() => Promise.resolve(m)); await page.preload(); return { ...m, default: page, data: undefined, route: m.route && { ...m.route, meta: undefined } }; });`,
    );
    expect(code).toContain(`const m1 = () => import("/app/src/routes/page.tsx");`);
  });

  it("leaves the page out of the server bundle", () => {
    const code = routesModule(client, path, false);
    expect(code).not.toContain("page.client");
    expect(code).toContain(`const m2 = { default: __clientOnly() };`);
    expect(code).toContain(`{ id: "/term", path: "/term", layouts: [m0], layoutIds: ["src/routes/layout.tsx"], errors: [], errorLevels: [], page: m2 },`);
  });

  it("imports nothing extra without one", () => {
    expect(routesModule(scanned, path, true)).not.toContain("clientOnly");
  });
});

describe("entry modules", () => {
  it("hydrates with the routes and app.tsx, and the dev modules in dev", () => {
    expect(entryClientModule({ app: "/app/src/app.tsx" }, ["virtual:gosolid/dev-styles", "virtual:gosolid/dev-console"])).toBe(
      [
        `import "virtual:gosolid/dev-styles";`,
        `import "virtual:gosolid/dev-console";`,
        `import { hydrateApp } from "@lunarhue/gosolid/client";`,
        `import { routes } from "virtual:gosolid/routes";`,
        `import App from "/app/src/app.tsx";`,
        `hydrateApp({ routes, app: App, hot: import.meta.hot });`,
        "",
      ].join("\n"),
    );
    expect(entryClientModule({})).toContain(`hydrateApp({ routes, hot: import.meta.hot });`);
  });

  it("renders root.tsx and app.tsx when they exist", () => {
    expect(entryServerModule({ root: "/app/src/root.tsx", app: "/app/src/app.tsx" })).toContain(
      `createServerEntry({ routes, assets, root: Root, app: App });`,
    );
    expect(entryServerModule({})).toContain(`createServerEntry({ routes, assets });`);
  });
});

describe("assets", () => {
  const manifest: ViteManifest = {
    "virtual:gosolid/entry-client.tsx": { file: "assets/entry-client-a1.js", isEntry: true, imports: ["_web-b2.js"], css: ["assets/entry-c3.css"] },
    "_web-b2.js": { file: "assets/web-b2.js" },
    "_shared-d4.js": { file: "assets/shared-d4.js", imports: ["_web-b2.js"] },
    "src/routes/layout.tsx": { file: "assets/layout-e5.js", imports: ["_web-b2.js"] },
    "src/routes/(authed)/layout.tsx": { file: "assets/layout-f6.js", imports: ["_shared-d4.js"], css: ["assets/authed-g7.css"] },
    "src/routes/(authed)/machines/[id]/page.tsx": { file: "assets/page-h8.js", imports: ["_shared-d4.js"] },
  };

  it("links the entry, its CSS, and each route's chunks beyond the entry's", () => {
    const assets = buildAssets(manifest, "/_client/", scanned);
    expect(assets.entry).toBe("/_client/assets/entry-client-a1.js");
    expect(assets.css).toEqual(["/_client/assets/entry-c3.css"]);
    expect(assets.modulepreload).toEqual(["/_client/assets/entry-client-a1.js", "/_client/assets/web-b2.js"]);
    expect(assets.routes["/machines/[id]"]).toEqual({
      css: ["/_client/assets/authed-g7.css"],
      modulepreload: ["/_client/assets/layout-e5.js", "/_client/assets/layout-f6.js", "/_client/assets/shared-d4.js", "/_client/assets/page-h8.js"],
    });
  });

  it("fails without an entry chunk", () => {
    expect(() => buildAssets({}, "/", scanned)).toThrow("has no entry chunk");
  });

  it("points at Vite in dev, with the stylesheets it is given", () => {
    expect(devAssets("/src/entry-client.tsx", { css: ["/src/app.css?direct"], routes: { "/": { css: ["/src/a.css?direct"], modulepreload: [] } } })).toMatchObject({
      css: ["/src/app.css?direct"],
      routes: { "/": { css: ["/src/a.css?direct"] } },
    });
    expect(devAssets("/@id/__x00__virtual:gosolid/entry-client.tsx")).toEqual({
      entry: "/@id/__x00__virtual:gosolid/entry-client.tsx",
      scripts: ["/@vite/client"],
      css: [],
      modulepreload: [],
      routes: {},
    });
  });
});

describe("devStyleUrl", () => {
  it("links a stylesheet by its path from the root, with ?direct", () => {
    expect(devStyleUrl("/app/src/app.css", "/app")).toBe("/src/app.css?direct");
    expect(devStyleUrl("/app/src/theme.module.scss", "/app")).toBe("/src/theme.module.scss?direct");
    expect(devStyleUrl("/app/node_modules/lib/dist/lib.css", "/app")).toBe("/node_modules/lib/dist/lib.css?direct");
    expect(devStyleUrl("/app/src/a.less?used", "/app")).toBe("/src/a.less?direct");
  });

  it("links a stylesheet outside the root through /@fs/", () => {
    expect(devStyleUrl("/repo/packages/ui/ui.css", "/repo/app")).toBe("/@fs/repo/packages/ui/ui.css?direct");
  });

  it("skips imports that don't apply the stylesheet, and anything else", () => {
    expect(devStyleUrl("/app/src/app.css?inline", "/app")).toBeUndefined();
    expect(devStyleUrl("/app/src/app.css?raw", "/app")).toBeUndefined();
    expect(devStyleUrl("/app/src/app.css?url", "/app")).toBeUndefined();
    expect(devStyleUrl("/app/src/page.tsx", "/app")).toBeUndefined();
    expect(devStyleUrl("\0virtual:x.css", "/app")).toBeUndefined();
  });
});

const graph = (imports: Record<string, string[]>, server: string[] = []): DevStyleGraph => ({
  imports: (id) => imports[id],
  serverOnly: (id) => server.includes(id),
});

describe("devStyles", () => {
  const routes = routesFromFiles(["layout.tsx", "page.tsx", "about/page.tsx", "term/page.client.tsx"], "src/routes");
  const entry = "\0virtual:gosolid/entry-server.tsx";

  it("splits the entry's stylesheets from each route's, in import order", () => {
    const styles = devStyles(
      graph({
        [entry]: ["/app/src/root.tsx", "\0virtual:gosolid/routes", "/app/src/app.tsx"],
        "/app/src/app.tsx": ["/app/src/app.css", "/app/src/nav.tsx", "/app/src/inline.css?inline", "/app/src/raw.css?raw"],
        "/app/src/nav.tsx": ["/app/src/nav.css"],
        "\0virtual:gosolid/routes": ["/app/src/routes/layout.tsx", "/app/src/routes/page.tsx", "/app/src/routes/about/page.tsx"],
        "/app/src/routes/layout.tsx": ["/app/src/nav.tsx", "/app/src/routes/layout.css"],
        "/app/src/routes/page.tsx": [],
        "/app/src/routes/about/page.tsx": ["/app/src/routes/about/about.css", "/app/src/app.css"],
      }),
      entry,
      routes,
      (module) => `/app/${module}`,
      "/app",
    );
    expect(styles.css).toEqual(["/src/app.css?direct", "/src/nav.css?direct"]);
    expect(styles.routes).toEqual({
      "/": { css: ["/src/routes/layout.css?direct"], modulepreload: [] },
      "/about": { css: ["/src/routes/layout.css?direct", "/src/routes/about/about.css?direct"], modulepreload: [] },
      // A page.client.tsx isn't in the server bundle, but its layouts are.
      "/term": { css: ["/src/routes/layout.css?direct"], modulepreload: [] },
    });
  });

  it("leaves out what server-only modules import themselves, as a build does", () => {
    const styles = devStyles(
      graph(
        {
          [entry]: ["/app/src/entry.css", "/app/src/root.tsx", "/app/src/app.tsx"],
          "/app/src/root.tsx": ["/app/src/root.css", "/app/src/shell.tsx"],
          "/app/src/shell.tsx": ["/app/src/shell.css"],
          "/app/src/app.tsx": ["/app/src/db.server.ts", "/app/src/app.css"],
          "/app/src/db.server.ts": ["/app/src/db.css"],
        },
        ["/app/src/root.tsx", "/app/src/db.server.ts"],
      ),
      entry,
      undefined,
      (module) => `/app/${module}`,
      "/app",
    );
    expect(styles).toEqual({ css: ["/src/app.css?direct"], routes: {} });
  });
});

describe("dev assets in the server bundle", () => {
  it("fills in the assets once the bundle is rendered", () => {
    const module = devAssetsModule();
    const code = `var assets_default = ${module.slice("export default ".length, -2)};\nrender(assets_default);\n`;
    const assets = devAssets("/src/entry-client.tsx", { css: ["/src/app.css?direct"], routes: {} });
    expect(fillDevAssets(code, assets)).toBe(`var assets_default = ${JSON.stringify(assets)};\nrender(assets_default);\n`);
    expect(fillDevAssets(code.replaceAll('"', "'"), assets)).toContain(JSON.stringify(assets));
    expect(fillDevAssets("render({});", assets)).toBeUndefined();
  });
});
