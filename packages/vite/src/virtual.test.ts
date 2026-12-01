import { describe, expect, it } from "vitest";
import { routesFromFiles } from "./routes.js";
import { buildAssets, devAssets, entryClientModule, entryServerModule, routesModule, type ViteManifest } from "./virtual.js";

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
      `{ id: "/machines/[id]", path: "/machines/{id}", layouts: [m0, m3], errors: [m1], errorLevels: [1], page: m4 },`,
    );
    expect(code).toContain(`{ id: "not-found", path: "/_not-found", layouts: [m0], errors: [m1], errorLevels: [1], page: m5 },`);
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
    expect(code).toContain(`import { clientOnly as __clientOnly } from "@lunarhue/solidgo";`);
    expect(code).toContain(
      `const m2 = () => import("/app/src/routes/term/page.client.tsx").then(async (m) => { const page = __clientOnly(() => Promise.resolve(m)); await page.preload(); return { ...m, default: page, data: undefined }; });`,
    );
    expect(code).toContain(`const m1 = () => import("/app/src/routes/page.tsx");`);
  });

  it("leaves the page out of the server bundle", () => {
    const code = routesModule(client, path, false);
    expect(code).not.toContain("page.client");
    expect(code).toContain(`const m2 = { default: __clientOnly() };`);
    expect(code).toContain(`{ id: "/term", path: "/term", layouts: [m0], errors: [], errorLevels: [], page: m2 },`);
  });

  it("imports nothing extra without one", () => {
    expect(routesModule(scanned, path, true)).not.toContain("clientOnly");
  });
});

describe("entry modules", () => {
  it("hydrates with the routes and app.tsx, and the dev console in dev", () => {
    expect(entryClientModule({ app: "/app/src/app.tsx" }, "virtual:solidgo/dev-console")).toBe(
      [
        `import "virtual:solidgo/dev-console";`,
        `import { hydrateApp } from "@lunarhue/solidgo/client";`,
        `import { routes } from "virtual:solidgo/routes";`,
        `import App from "/app/src/app.tsx";`,
        `hydrateApp({ routes, app: App, hot: import.meta.hot });`,
        "",
      ].join("\n"),
    );
    expect(entryClientModule({}, undefined)).toContain(`hydrateApp({ routes, hot: import.meta.hot });`);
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
    "virtual:solidgo/entry-client.tsx": { file: "assets/entry-client-a1.js", isEntry: true, imports: ["_web-b2.js"], css: ["assets/entry-c3.css"] },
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

  it("points at Vite in dev", () => {
    expect(devAssets("/@id/__x00__virtual:solidgo/entry-client.tsx")).toEqual({
      entry: "/@id/__x00__virtual:solidgo/entry-client.tsx",
      scripts: ["/@vite/client"],
      css: [],
      modulepreload: [],
      routes: {},
    });
  });
});
