import { describe, expect, it } from "vitest";
import { formatQuery, parseQuery, pathKey, resolvePath } from "./query.js";

describe("parseQuery", () => {
  it("decodes the way URLSearchParams does", () => {
    for (const search of ["?a=1&b=two+words&a=3", "x=%E2%9C%93&y&=z&&w=a=b", "", "?", "bad=%zz", "k%20=v%2B"]) {
      expect(parseQuery(search)).toEqual([...new URLSearchParams(search)]);
    }
  });
});

describe("formatQuery", () => {
  it("encodes the way URLSearchParams does", () => {
    const pairs = [
      ["q", "a b"],
      ["sym", "!'()*~-._&=+/?#%"],
      ["uni", "✓ é"],
      ["", "empty"],
    ] as const;
    expect(formatQuery(pairs)).toBe(new URLSearchParams(pairs.map(([k, v]) => [k, v])).toString());
  });
});

describe("resolvePath", () => {
  const cases = [
    ["/machines?page=2#top", "/"],
    ["?q=1", "/machines/m1?page=2#x"],
    ["#frag", "/machines/m1?page=2"],
    ["m2", "/machines/m1"],
    ["../settings", "/machines/m1"],
    ["./", "/a/b"],
    ["/a/./b/../c", "/"],
    ["", "/a?b#c"],
    ["/x?", "/"],
  ] as const;

  it.each(cases)("resolves %s against %s like URL", (to, from) => {
    const url = new URL(to, `http://h${from}`);
    expect(resolvePath(to, from)).toEqual({ pathname: url.pathname, search: url.search, hash: url.hash });
  });
});

describe("pathKey", () => {
  it.each([
    ["/orgs/café", "/orgs/caf%C3%A9"],
    ["/orgs/caf%c3%a9", "/orgs/caf%C3%A9"],
    ["/orgs/%63afé", "/orgs/caf%C3%A9"],
    ["/orgs/my org", "/orgs/my%20org"],
    ["/orgs/my%2Borg", "/orgs/my+org"],
    ["/orgs/a:b@c;d=e&f,g$h", "/orgs/a:b@c;d=e&f,g$h"],
    ["/docs/", "/docs/"],
    ["/", "/"],
    ["/orgs/café?q=é", "/orgs/caf%C3%A9?q=é"],
  ])("spells %s as %s", (path, key) => {
    expect(pathKey(path)).toBe(key);
  });

  // Each means something else decoded once more, or isn't valid UTF-8.
  it.each(["/a%2Fb", "/a%3Fb", "/a%23b", "/caf%25C3%25A9", "/my%2520org", "/%2e%2E/a", "/%2E", "/%FF", "/100%"])("keeps %s", (path) => {
    expect(pathKey(path)).toBe(path);
  });

  it("changes nothing the second time", () => {
    for (const path of ["/a%2fb", "/é%2525 x", "/%2Bé+", "/%"]) expect(pathKey(pathKey(path))).toBe(pathKey(path));
  });
});
