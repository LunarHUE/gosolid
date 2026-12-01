import { describe, expect, it } from "vitest";
import { compareSpecificity, compilePattern, matchPattern } from "./match.js";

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
