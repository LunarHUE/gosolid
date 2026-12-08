import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { routesFromFiles, scanRoutes, scopeRoutes, type ScannedRoute } from "./routes.js";

const scan = (...files: string[]) => routesFromFiles(files, "src/routes").routes;
const byId = (routes: readonly ScannedRoute[], id: string) => routes.find((route) => route.id === id);

describe("routesFromFiles", () => {
  it("makes the index route from page.tsx at the top", () => {
    expect(scan("page.tsx")).toEqual([
      { id: "/", path: "/", params: [], module: "src/routes/page.tsx", layouts: [], errors: [], errorLevels: [] },
    ]);
  });

  it("nests static routes", () => {
    const routes = scan("page.tsx", "settings/page.tsx", "settings/profile/page.ts");
    expect(routes.map((route) => [route.id, route.path, route.module])).toEqual([
      ["/", "/", "src/routes/page.tsx"],
      ["/settings", "/settings", "src/routes/settings/page.tsx"],
      ["/settings/profile", "/settings/profile", "src/routes/settings/profile/page.ts"],
    ]);
  });

  it("leaves route groups out of the path but keeps their layouts", () => {
    const routes = scan(
      "layout.tsx",
      "(authed)/layout.tsx",
      "(authed)/machines/[id]/page.tsx",
      "(authed)/(admin)/layout.tsx",
      "(authed)/(admin)/users/page.tsx",
      "(auth)/login/page.tsx",
    );
    expect(byId(routes, "/machines/[id]")).toEqual({
      id: "/machines/[id]",
      path: "/machines/{id}",
      params: ["id"],
      module: "src/routes/(authed)/machines/[id]/page.tsx",
      layouts: ["src/routes/layout.tsx", "src/routes/(authed)/layout.tsx"],
      errors: [],
      errorLevels: [],
    });
    expect(byId(routes, "/users")?.layouts).toEqual([
      "src/routes/layout.tsx",
      "src/routes/(authed)/layout.tsx",
      "src/routes/(authed)/(admin)/layout.tsx",
    ]);
    expect(byId(routes, "/login")?.layouts).toEqual(["src/routes/layout.tsx"]);
  });

  it("turns [param] into {param} and lists params in order", () => {
    const route = byId(scan("orgs/[org]/machines/[id]/page.tsx"), "/orgs/[org]/machines/[id]");
    expect(route?.path).toBe("/orgs/{org}/machines/{id}");
    expect(route?.params).toEqual(["org", "id"]);
  });

  it("turns [...splat] into {splat...}", () => {
    const routes = scan("docs/[...path]/page.tsx", "[...rest]/page.tsx", "page.tsx", "docs/page.tsx");
    expect(byId(routes, "/docs/[...path]")).toMatchObject({ path: "/docs/{path...}", params: ["path"] });
    expect(byId(routes, "/[...rest]")).toMatchObject({ path: "/{rest...}", params: ["rest"] });
    expect(byId(routes, "/docs/[...path]")).not.toHaveProperty("optionalSplat");
  });

  it("turns [[...slug]] into {slug...} that also matches the path without it", () => {
    const routes = scan("docs/[[...slug]]/page.tsx", "[[...rest]]/(g)/page.tsx", "about/page.tsx");
    expect(byId(routes, "/docs/[[...slug]]")).toEqual({
      id: "/docs/[[...slug]]",
      path: "/docs/{slug...}",
      params: ["slug"],
      optionalSplat: true,
      module: "src/routes/docs/[[...slug]]/page.tsx",
      layouts: [],
      errors: [],
      errorLevels: [],
    });
    expect(byId(routes, "/[[...rest]]")).toMatchObject({ path: "/{rest...}", params: ["rest"], optionalSplat: true });
  });

  it("collects error.tsx files outermost first", () => {
    const routes = scan("error.tsx", "(authed)/error.tsx", "(authed)/machines/page.tsx", "about/page.tsx");
    expect(byId(routes, "/machines")?.errors).toEqual(["src/routes/error.tsx", "src/routes/(authed)/error.tsx"]);
    expect(byId(routes, "/about")?.errors).toEqual(["src/routes/error.tsx"]);
  });

  it("gives each error.tsx the level below its own folder's layout", () => {
    const routes = scan(
      "layout.tsx",
      "error.tsx",
      "(authed)/layout.tsx",
      "(authed)/machines/error.tsx",
      "(authed)/machines/[id]/layout.tsx",
      "(authed)/machines/[id]/error.tsx",
      "(authed)/machines/[id]/page.tsx",
      "(authed)/about/page.tsx",
    );
    // Levels index [root layout, (authed) layout, [id] layout, page].
    expect(byId(routes, "/machines/[id]")).toMatchObject({
      errors: ["src/routes/error.tsx", "src/routes/(authed)/machines/error.tsx", "src/routes/(authed)/machines/[id]/error.tsx"],
      errorLevels: [1, 2, 3],
    });
    expect(byId(routes, "/about")).toMatchObject({ errors: ["src/routes/error.tsx"], errorLevels: [1] });
    // An error.tsx above every layout wraps the outermost one.
    expect(byId(scan("error.tsx", "(app)/layout.tsx", "(app)/page.tsx"), "/")).toMatchObject({ errorLevels: [0] });
  });

  it("makes the not-found route from not-found.tsx", () => {
    const routes = scan("layout.tsx", "page.tsx", "not-found.tsx");
    expect(byId(routes, "not-found")).toEqual({
      id: "not-found",
      path: "/_not-found",
      params: [],
      module: "src/routes/not-found.tsx",
      layouts: ["src/routes/layout.tsx"],
      errors: [],
      errorLevels: [],
    });
  });

  it("accepts not-found.tsx in a top-level group", () => {
    const routes = scan("(app)/layout.tsx", "(app)/not-found.tsx");
    expect(byId(routes, "not-found")?.layouts).toEqual(["src/routes/(app)/layout.tsx"]);
  });

  it("ignores files that aren't routes, and dot folders", () => {
    const routes = scan("page.tsx", "components/Button.tsx", "page.test.tsx", ".cache/page.tsx", "util.ts", "layout.css");
    expect(routes.map((route) => route.id)).toEqual(["/"]);
  });

  it("is sorted by id whatever order the files come in", () => {
    const files = ["z/page.tsx", "a/[id]/page.tsx", "page.tsx", "not-found.tsx", "a/page.tsx", "(g)/m/page.tsx"];
    const forward = routesFromFiles(files, "src/routes");
    const shuffled = ["(g)/m/page.tsx", "a/page.tsx", "not-found.tsx", "page.tsx", "a/[id]/page.tsx", "z/page.tsx"];
    const other = routesFromFiles(shuffled, "src/routes");
    expect(JSON.stringify(other)).toBe(JSON.stringify(forward));
    expect(forward.routes.map((route) => route.id)).toEqual(["/", "/a", "/a/[id]", "/m", "/z", "not-found"]);
  });

  it("makes a client-only route from page.client.tsx", () => {
    const routes = scan("layout.tsx", "(authed)/layout.tsx", "(authed)/terminal/[id]/page.client.tsx", "about/page.client.ts", "page.tsx");
    expect(byId(routes, "/terminal/[id]")).toEqual({
      id: "/terminal/[id]",
      path: "/terminal/{id}",
      params: ["id"],
      module: "src/routes/(authed)/terminal/[id]/page.client.tsx",
      layouts: ["src/routes/layout.tsx", "src/routes/(authed)/layout.tsx"],
      errors: [],
      errorLevels: [],
      clientOnly: true,
    });
    expect(byId(routes, "/about")).toMatchObject({ module: "src/routes/about/page.client.ts", clientOnly: true });
    expect(byId(routes, "/")).not.toHaveProperty("clientOnly");
  });

  it("writes module paths with / whatever the routesDir separator", () => {
    expect(routesFromFiles(["page.tsx"], "src\\routes\\").routes[0]?.module).toBe("src/routes/page.tsx");
    expect(routesFromFiles(["page.tsx"], ".").routes[0]?.module).toBe("page.tsx");
  });
});

describe("scopeRoutes", () => {
  const all = routesFromFiles(["layout.tsx", "page.tsx", "a/layout.tsx", "a/error.tsx", "a/page.tsx", "b/page.tsx", "not-found.tsx"], "src/routes");

  it("keeps the named routes, with their layouts and error modules, and the not-found route", () => {
    const scoped = scopeRoutes(all, ["/a"]);
    expect(scoped.routes.map((route) => route.id)).toEqual(["/a", "not-found"]);
    expect(scoped.routes[0]).toBe(all.routes.find((route) => route.id === "/a"));
    expect(scoped.routes[0]?.layouts).toEqual(["src/routes/layout.tsx", "src/routes/a/layout.tsx"]);
    expect(scoped.routes[0]?.errors).toEqual(["src/routes/a/error.tsx"]);
  });

  it("keeps only the not-found route for ids no route has, and every route without ids", () => {
    expect(scopeRoutes(all, ["/gone"]).routes.map((route) => route.id)).toEqual(["not-found"]);
    expect(scopeRoutes(all, []).routes.map((route) => route.id)).toEqual(["not-found"]);
    expect(scopeRoutes(all, undefined)).toBe(all);
  });
});

describe("routesFromFiles errors", () => {
  it("refuses page.tsx and page.client.tsx in one folder", () => {
    expect(() => scan("a/page.tsx", "a/page.client.tsx")).toThrow(
      "gosolid[GS202]: src/routes/a/page.tsx and src/routes/a/page.client.tsx are both the page of one folder. Keep page.tsx for a page the server renders, or page.client.tsx for one only the browser renders.",
    );
    expect(() => scan("a/page.client.ts", "a/page.client.tsx")).toThrow("are both the page of one folder. Keep one.");
  });

  it("refuses one path in two groups", () => {
    expect(() => scan("(a)/foo/page.tsx", "(b)/foo/page.tsx")).toThrow(
      "src/routes/(a)/foo/page.tsx (/foo) and src/routes/(b)/foo/page.tsx (/foo) match the same paths",
    );
  });

  it("refuses a group page on top of the index", () => {
    expect(() => scan("page.tsx", "(authed)/page.tsx")).toThrow("match the same paths");
  });

  it("refuses params that differ only by name", () => {
    expect(() => scan("machines/[id]/page.tsx", "machines/[slug]/page.tsx")).toThrow(
      "src/routes/machines/[id]/page.tsx (/machines/{id}) and src/routes/machines/[slug]/page.tsx (/machines/{slug}) match the same paths",
    );
  });

  it("refuses splats that differ only by name", () => {
    expect(() => scan("docs/[...a]/page.tsx", "docs/[...b]/page.tsx")).toThrow("match the same paths");
  });

  it("refuses a page on the path an optional catch-all leaves out", () => {
    expect(() => scan("docs/page.tsx", "docs/[[...slug]]/page.tsx")).toThrow(
      "src/routes/docs/page.tsx (/docs) and src/routes/docs/[[...slug]]/page.tsx (/docs) match the same paths",
    );
    expect(() => scan("page.tsx", "[[...slug]]/page.tsx")).toThrow("match the same paths");
    expect(() => scan("(a)/docs/page.tsx", "(b)/docs/[[...slug]]/page.tsx")).toThrow("match the same paths");
  });

  it("refuses a splat and an optional catch-all on the same folder", () => {
    expect(() => scan("docs/[...a]/page.tsx", "docs/[[...b]]/page.tsx")).toThrow(
      "src/routes/docs/[...a]/page.tsx (/docs/{a...}) and src/routes/docs/[[...b]]/page.tsx (/docs/{b...}) match the same paths",
    );
  });

  it("allows literals and params beside an optional catch-all", () => {
    const routes = scan("docs/[[...slug]]/page.tsx", "docs/new/page.tsx", "docs/[id]/page.tsx", "page.tsx", "blog/[[...rest]]/page.tsx");
    expect(routes.map((route) => route.id)).toEqual(["/", "/blog/[[...rest]]", "/docs/[[...slug]]", "/docs/[id]", "/docs/new"]);
  });

  it("refuses patterns that overlap with neither more specific", () => {
    expect(() => scan("[org]/settings/page.tsx", "machines/[id]/page.tsx")).toThrow("neither is more specific");
  });

  it("allows a literal beside a param, as net/http does", () => {
    const routes = scan("machines/new/page.tsx", "machines/[id]/page.tsx", "machines/[...rest]/page.tsx");
    expect(routes.map((route) => route.path)).toEqual(["/machines/{rest...}", "/machines/{id}", "/machines/new"]);
  });

  it("refuses a splat that isn't last", () => {
    expect(() => scan("docs/[...path]/edit/page.tsx")).toThrow(
      "src/routes/docs/[...path]/edit: a splat [...name] must be the last segment",
    );
  });

  it("refuses an optional catch-all that isn't last", () => {
    expect(() => scan("docs/[[...slug]]/more/page.tsx")).toThrow(
      "gosolid[GS204]: src/routes/docs/[[...slug]]/more: an optional catch-all [[...name]] must be the last segment",
    );
    expect(() => scan("docs/[[...slug]]/[id]/page.tsx")).toThrow("gosolid[GS204]");
  });

  it("allows a group after a splat", () => {
    expect(scan("docs/[...path]/(g)/page.tsx")[0]?.path).toBe("/docs/{path...}");
  });

  it("refuses a param used twice", () => {
    expect(() => scan("[id]/x/[id]/page.tsx")).toThrow('the param "id" appears twice');
  });

  it("refuses malformed folder names", () => {
    expect(() => scan("[id/page.tsx")).toThrow("is not a valid param");
    expect(() => scan("[1d]/page.tsx")).toThrow("is not a valid param");
    expect(() => scan("[...]/page.tsx")).toThrow("is not a valid splat");
    expect(() => scan("[[opt]]/page.tsx")).toThrow("is not a valid optional catch-all");
    expect(() => scan("[[...opt]/page.tsx")).toThrow("is not a valid optional catch-all");
    expect(() => scan("[[...1x]]/page.tsx")).toThrow("is not a valid optional catch-all");
    expect(() => scan("()/page.tsx")).toThrow("is not a valid route group");
    expect(() => scan("a{b}/page.tsx")).toThrow("can't appear in a route path");
    expect(() => scan("a b/page.tsx")).toThrow("can't appear in a route path");
  });

  it("refuses page.tsx beside page.ts", () => {
    expect(() => scan("page.ts", "page.tsx")).toThrow("are both the page of one folder");
  });

  it("refuses not-found.tsx under a URL segment", () => {
    expect(() => scan("machines/not-found.tsx")).toThrow("not-found goes at the top of the routes folder");
  });

  it("refuses two not-found routes", () => {
    expect(() => scan("not-found.tsx", "(app)/not-found.tsx")).toThrow("are both not-found routes");
  });

  it("refuses a page that conflicts with the not-found path", () => {
    expect(() => scan("not-found.tsx", "_not-found/page.tsx")).toThrow("match the same paths");
  });
});

describe("scanRoutes", () => {
  let root: string | undefined;
  afterEach(() => {
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  const app = (...files: string[]): string => {
    const dir = mkdtempSync(join(tmpdir(), "gosolid-routes-"));
    for (const file of files) {
      const path = join(dir, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, "export default () => null;\n");
    }
    root = dir;
    return dir;
  };

  it("reads the routes folder from disk", () => {
    const dir = app(
      "src/routes/layout.tsx",
      "src/routes/page.tsx",
      "src/routes/(authed)/layout.tsx",
      "src/routes/(authed)/machines/[id]/page.tsx",
      "src/routes/not-found.tsx",
      "src/routes/.hidden/page.tsx",
      "src/other/page.tsx",
    );
    const { routes } = scanRoutes("src/routes", { root: dir });
    expect(routes.map((route) => route.module)).toEqual([
      "src/routes/page.tsx",
      "src/routes/(authed)/machines/[id]/page.tsx",
      "src/routes/not-found.tsx",
    ]);
    expect(scanRoutes(join(dir, "src/routes"), { root: dir })).toEqual({ routes, layout: "src/routes/layout.tsx" });
  });

  it("throws when the folder is missing", () => {
    const dir = app();
    expect(() => scanRoutes("src/routes", { root: dir })).toThrow("ENOENT");
  });
});
