import { describe, expect, it } from "vitest";
import { headTags, mergeHeads } from "./head.js";

describe("mergeHeads", () => {
  it("wraps the innermost title in the nearest template above it", () => {
    expect(mergeHeads([{ titleTemplate: "%s | Acme" }, { title: "Machines" }])?.title).toBe("Machines | Acme");
    expect(mergeHeads([{ titleTemplate: (title) => `${title.toUpperCase()}!` }, { title: "hi" }])?.title).toBe("HI!");
    // A template wraps nested titles, not its own level's.
    expect(mergeHeads([{ title: "Acme", titleTemplate: "%s | Acme" }])?.title).toBe("Acme");
    expect(mergeHeads([{ title: "Acme", titleTemplate: "%s | Acme" }, {}])?.title).toBe("Acme");
    // The nearest template wins, and every %s is filled.
    expect(mergeHeads([{ titleTemplate: "%s | Acme" }, { titleTemplate: "%s / Docs / %s" }, { title: "$&" }])?.title).toBe("$& / Docs / $&");
  });

  it("adds up meta and links, a deeper tag replacing one with the same key", () => {
    const merged = mergeHeads([
      { meta: [{ name: "description", content: "outer" }, { property: "og:site_name", content: "Acme" }], links: [{ rel: "canonical", href: "/a" }, { rel: "icon", href: "/a.ico" }] },
      undefined,
      { meta: [{ name: "description", content: "inner" }], links: [{ rel: "canonical", href: "/b" }, { rel: "icon", href: "/b.ico" }] },
    ]);
    expect(merged?.meta).toEqual([{ property: "og:site_name", content: "Acme" }, { name: "description", content: "inner" }]);
    expect(merged?.links).toEqual([{ rel: "icon", href: "/a.ico" }, { rel: "canonical", href: "/b" }, { rel: "icon", href: "/b.ico" }]);
  });

  it("is undefined when no level has a head", () => {
    expect(mergeHeads([])).toBeUndefined();
    expect(mergeHeads([undefined, undefined])).toBeUndefined();
  });
});

describe("headTags", () => {
  it("marks meta and link tags as the router's", () => {
    expect(headTags({ title: "t", meta: [{ name: "a", content: "b" }], links: [{ rel: "canonical", href: "/x" }] })).toEqual([
      { tag: "title", props: { children: "t" } },
      { tag: "meta", props: { name: "a", content: "b", "data-gosolid-head": "" } },
      { tag: "link", props: { rel: "canonical", href: "/x", "data-gosolid-head": "" } },
    ]);
  });
});
