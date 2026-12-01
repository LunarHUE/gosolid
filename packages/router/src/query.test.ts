import { describe, expect, it } from "vitest";
import { formatQuery, parseQuery, resolvePath } from "./query.js";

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
