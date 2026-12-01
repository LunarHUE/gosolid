import { describe, expect, it } from "vitest";
import { compareSpecificity, compilePattern, matchPattern, matchRoutes, notFoundRoute } from "./match.js";

const match = (pattern: string, path: string) => matchPattern(compilePattern(pattern), path);

describe("matchPattern", () => {
  it("matches literals and decodes params", () => {
    expect(match("/machines/{id}", "/machines/m%201")).toEqual({ id: "m 1" });
    expect(match("/machines/{id}", "/machines")).toBeUndefined();
    expect(match("/machines/{id}", "/machines/m1/logs")).toBeUndefined();
  });

  it("gives a splat the rest of the path", () => {
    expect(match("/docs/{path...}", "/docs/guides/intro")).toEqual({ path: "guides/intro" });
  });

  it("matches {$} only at the end", () => {
    expect(match("/{$}", "/")).toEqual({});
    expect(match("/{$}", "/x")).toBeUndefined();
  });

  it("ranks literals ahead of params ahead of splats", () => {
    const patterns = ["/docs/{path...}", "/docs/{id}", "/docs/new"].map(compilePattern);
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

  it("never matches the not-found route by path", () => {
    expect(matchRoutes(routes, "/_not-found")).toBeUndefined();
    expect(notFoundRoute(routes)?.id).toBe("not-found");
    expect(notFoundRoute(routes.slice(1))).toBeUndefined();
  });
});
