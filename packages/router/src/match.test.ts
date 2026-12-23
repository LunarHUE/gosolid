import { readFileSync } from "node:fs";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { compareSpecificity, compilePattern, matchPattern, matchRoutes, notFoundRoute, pagePath } from "./match.js";

const match = (pattern: string, path: string) => matchPattern(compilePattern(pattern), path);
const optional = (pattern: string, path: string) => matchPattern(compilePattern(pattern, true), path);

describe("matchPattern", () => {
  it("matches literals and decodes params", () => {
    expect(match("/machines/{id}", "/machines/m%201")).toEqual({ id: "m 1" });
    expect(match("/machines/{id}", "/machines")).toBeUndefined();
    expect(match("/machines/{id}", "/machines/m1/logs")).toBeUndefined();
  });

  it("gives a splat the rest of the path", () => {
    expect(match("/docs/{path...}", "/docs/guides/intro")).toEqual({ path: "guides/intro" });
    expect(match("/docs/{path...}", "/docs/")).toEqual({ path: "" });
  });

  it("needs the slash before a splat, as Go does", () => {
    expect(match("/docs/{path...}", "/docs")).toBeUndefined();
    expect(match("/{path...}", "/")).toEqual({ path: "" });
  });

  it("matches an optional catch-all with or without its segment", () => {
    expect(optional("/docs/{slug...}", "/docs")).toEqual({ slug: "" });
    expect(optional("/docs/{slug...}", "/docs/")).toEqual({ slug: "" });
    expect(optional("/docs/{slug...}", "/docs/a/b%20c")).toEqual({ slug: "a/b c" });
    expect(optional("/docs/{slug...}", "/doc")).toBeUndefined();
    expect(optional("/{slug...}", "/")).toEqual({ slug: "" });
    expect(optional("/{slug...}", "/a/b")).toEqual({ slug: "a/b" });
  });

  it("matches {$} only at the end", () => {
    expect(match("/{$}", "/")).toEqual({});
    expect(match("/{$}", "/x")).toBeUndefined();
  });

  it("ranks literals ahead of params ahead of splats", () => {
    const patterns = ["/docs/{path...}", "/docs/{id}", "/docs/new"].map((p) => compilePattern(p));
    patterns.sort(compareSpecificity);
    expect(patterns.map((p) => p.pattern)).toEqual(["/docs/new", "/docs/{id}", "/docs/{path...}"]);
  });
});

describe("matchRoutes", () => {
  const routes = [
    { id: "not-found", path: "/_not-found" },
    { id: "/machines/[id]", path: "/machines/{id}" },
    { id: "/machines/new", path: "/machines/new" },
    { id: "/", path: "/" },
  ];

  it("picks the most specific route, as Go does", () => {
    expect(matchRoutes(routes, "/machines/new")?.route.id).toBe("/machines/new");
    expect(matchRoutes(routes, "/machines/m1")).toEqual({ route: routes[1], params: { id: "m1" } });
    expect(matchRoutes(routes, "/")?.route.id).toBe("/");
  });

  it("matches an optional catch-all on its base path, behind more specific routes", () => {
    const table = [
      { id: "/docs/[[...slug]]", path: "/docs/{slug...}", optionalSplat: true },
      { id: "/docs/new", path: "/docs/new" },
      { id: "/[[...rest]]", path: "/{rest...}", optionalSplat: true },
      { id: "/about", path: "/about" },
    ];
    expect(matchRoutes(table, "/docs")).toEqual({ route: table[0], params: { slug: "" } });
    expect(matchRoutes(table, "/docs/a/b")).toEqual({ route: table[0], params: { slug: "a/b" } });
    expect(matchRoutes(table, "/docs/new")?.route.id).toBe("/docs/new");
    expect(matchRoutes(table, "/")).toEqual({ route: table[2], params: { rest: "" } });
    expect(matchRoutes(table, "/a/b")).toEqual({ route: table[2], params: { rest: "a/b" } });
    expect(matchRoutes(table, "/about")?.route.id).toBe("/about");
  });

  it("sends a bare path to its page, not to a splat under it", () => {
    const table = [
      { id: "/docs/[...path]", path: "/docs/{path...}" },
      { id: "/docs", path: "/docs" },
    ];
    expect(matchRoutes(table, "/docs")?.route.id).toBe("/docs");
    expect(matchRoutes(table, "/docs/x")?.route.id).toBe("/docs/[...path]");
  });

  it("drops a trailing slash, as Go does", () => {
    const table = [
      { id: "/", path: "/" },
      { id: "/machines", path: "/machines" },
      { id: "/machines/[id]", path: "/machines/{id}" },
      { id: "/files/[...path]", path: "/files/{path...}" },
    ];
    expect(matchRoutes(table, "/")?.route.id).toBe("/");
    expect(matchRoutes(table, "/machines/")?.route.id).toBe("/machines");
    expect(matchRoutes(table, "/machines/m1/")).toEqual({ route: table[2], params: { id: "m1" } });
    expect(matchRoutes(table, "/files/a/b/")).toEqual({ route: table[3], params: { path: "a/b" } });
    // Nothing matches /files, so the slash stays.
    expect(matchRoutes(table, "/files/")).toEqual({ route: table[3], params: { path: "" } });
    expect(matchRoutes(table, "/nowhere/")).toBeUndefined();
    const rest = [
      { id: "/[[...rest]]", path: "/{rest...}", optionalSplat: true },
      { id: "/about", path: "/about" },
    ];
    expect(matchRoutes(rest, "/about/")?.route.id).toBe("/about");
  });

  it.each(["/settings/", "/settings/{$}"])("keeps the slash for a route at %s, as Go does", (path) => {
    const table = [
      { id: "bare", path: "/settings" },
      { id: "slash", path },
      { id: "tls", path: "/settings/tls" },
    ];
    expect(matchRoutes(table, "/settings")?.route.id).toBe("bare");
    expect(matchRoutes(table, "/settings/")?.route.id).toBe("slash");
    expect(matchRoutes(table, "/settings/tls/")?.route.id).toBe("tls");
    // The path matches only itself, not what is under it.
    expect(matchRoutes(table, "/settings/x")).toBeUndefined();
    expect(matchRoutes(table.slice(1), "/settings/")?.route.id).toBe("slash");
    expect(matchRoutes(table.slice(1), "/settings")).toBeUndefined();
  });

  it("never matches the not-found route by path", () => {
    expect(matchRoutes(routes, "/_not-found")).toBeUndefined();
    expect(notFoundRoute(routes)?.id).toBe("not-found");
    expect(notFoundRoute(routes.slice(1))).toBeUndefined();
  });
});

// go/gosolid/trailingslash_test.go sends the same cases through the App.
describe("contract/trailing-slash.json", () => {
  const schema = v.object({
    routes: v.array(v.object({ id: v.string(), path: v.string(), optionalSplat: v.optional(v.boolean()) })),
    cases: v.array(v.object({ path: v.string(), redirect: v.string(), always: v.string() })),
  });
  const fixture = v.parse(schema, JSON.parse(readFileSync(new URL("../../../contract/trailing-slash.json", import.meta.url), "utf8")));

  it.each(fixture.cases)("$path", ({ path, redirect, always }) => {
    expect(pagePath(fixture.routes, path, "redirect")).toBe(redirect);
    expect(pagePath(fixture.routes, path, "always")).toBe(always);
    expect(pagePath(fixture.routes, path, "preserve")).toBe(path);
  });
});
