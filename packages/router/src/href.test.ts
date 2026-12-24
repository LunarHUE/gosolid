import { describe, expect, it } from "vitest";
import { buildHref, href } from "./index.js";

describe("href", () => {
  it("fills in params and percent-encodes them", () => {
    expect(href("/machines/[id]", { params: { id: "m 1/2" } })).toBe("/machines/m%201%2F2");
  });

  it("keeps the slashes of a splat", () => {
    expect(href("/docs/[...path]", { params: { path: "guides/a b" } })).toBe("/docs/guides/a%20b");
  });

  it("drops an optional catch-all left out or empty, with its slash", () => {
    expect(href("/guides/[[...slug]]")).toBe("/guides");
    expect(href("/guides/[[...slug]]", { params: {} })).toBe("/guides");
    expect(href("/guides/[[...slug]]", { params: { slug: undefined } })).toBe("/guides");
    expect(buildHref("/guides/[[...slug]]", { params: { slug: "" }, search: { q: "x" } })).toBe("/guides?q=x");
    expect(href("/guides/[[...slug]]", { params: { slug: "a/b c" } })).toBe("/guides/a/b%20c");
    expect(buildHref("/[[...rest]]")).toBe("/");
    expect(buildHref("/[[...rest]]", { params: { rest: "a/b" }, hash: "x" })).toBe("/a/b#x");
    expect(buildHref("/orgs/[org]/[[...rest]]", { params: { org: "o 1" } })).toBe("/orgs/o%201");
  });

  it("writes search and hash", () => {
    expect(href("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" }, hash: "top" })).toBe("/machines/m1?tab=logs#top");
    expect(href("/", { hash: "#a" })).toBe("/#a");
    expect(href("/")).toBe("/");
  });

  it("repeats array values and skips undefined and null", () => {
    expect(buildHref("/x", { search: { tag: ["a", "b"], page: 2, on: true, none: undefined, empty: null } })).toBe(
      "/x?tag=a&tag=b&page=2&on=true",
    );
  });

  it("writes dates, and objects that are a string in JSON, without quotes", () => {
    const date = new Date("2026-01-15T00:00:00.000Z");
    expect(buildHref("/x", { search: { from: date, days: [date, date] } })).toBe(
      "/x?from=2026-01-15T00%3A00%3A00.000Z&days=2026-01-15T00%3A00%3A00.000Z&days=2026-01-15T00%3A00%3A00.000Z",
    );
    expect(buildHref("/x", { search: { site: new URL("https://acme.test/") } })).toBe("/x?site=https%3A%2F%2Facme.test%2F");
  });

  it("calls toJSON with the root key and serializes its result only once", () => {
    const label = { toJSON: (key: string) => `a"${key}b` };
    const nested = { toJSON: () => new Date("2026-01-15") };
    expect(buildHref("/x", { search: { label, nested } })).toBe("/x?label=a%22b&nested=%7B%7D");
  });

  it("skips an invalid date and keeps other objects as JSON", () => {
    expect(buildHref("/x", { search: { from: new Date("never"), range: { min: 1 } } })).toBe("/x?range=%7B%22min%22%3A1%7D");
  });

  it("throws on a missing param", () => {
    expect(() => buildHref("/machines/[id]")).toThrow("needs the param id");
  });
});
