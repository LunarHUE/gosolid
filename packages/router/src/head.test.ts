import { describe, expect, it } from "vitest";
import { headTags, mergeHeads } from "./head.js";

describe("mergeHeads", () => {
  it("wraps the innermost title in the nearest template above it", () => {
    expect(mergeHeads([{ titleTemplate: "%s | Acme" }, { title: "Machines" }])?.title).toBe("Machines | Acme");
    expect(mergeHeads([{ titleTemplate: (title) => `${title?.toUpperCase()}!` }, { title: "hi" }])?.title).toBe("HI!");
    // A template wraps nested titles, not its own level's.
    expect(mergeHeads([{ title: "Acme", titleTemplate: "%s | Acme" }])?.title).toBe("Acme");
    expect(mergeHeads([{ title: "Acme", titleTemplate: "%s | Acme" }, {}])?.title).toBe("Acme");
    // The nearest template wins, and every %s is filled.
    expect(mergeHeads([{ titleTemplate: "%s | Acme" }, { titleTemplate: "%s / Docs / %s" }, { title: "$&" }])?.title).toBe("$& / Docs / $&");
  });

  it("lets a nested template replace the outer one for the routes inside it", () => {
    const heads = [{ titleTemplate: "%s · My App" }, { title: "Docs", titleTemplate: "%s · Docs · My App" }];
    expect(mergeHeads([...heads, { title: "Intro" }])?.title).toBe("Intro · Docs · My App");
    // The layout's own title goes through the outer template.
    expect(mergeHeads([...heads, {}])?.title).toBe("Docs · My App");
  });

  it("opts a route out of the templates above it with null", () => {
    const app = { titleTemplate: "%s · My App" };
    expect(mergeHeads([app, { title: "Sign in", titleTemplate: null }])?.title).toBe("Sign in");
    expect(mergeHeads([app, { titleTemplate: "%s · Docs" }, { title: "Print", titleTemplate: null }])?.title).toBe("Print");
    // A layout's null reaches the pages inside it, until a deeper template.
    expect(mergeHeads([app, { titleTemplate: null }, { title: "Bare" }])?.title).toBe("Bare");
    expect(mergeHeads([app, { titleTemplate: null }, { titleTemplate: "%s · Docs" }, { title: "Intro" }])?.title).toBe("Intro · Docs");
    // Without a title of its own, the route has none.
    expect(mergeHeads([{ titleTemplate: () => "My App" }, { titleTemplate: null }])?.title).toBeUndefined();
  });

  it("gives a function template undefined when no route inside sets a title", () => {
    const app = { titleTemplate: (title?: string) => (title === undefined ? "My App" : `${title} · My App`) };
    expect(mergeHeads([app])?.title).toBe("My App");
    expect(mergeHeads([app, { meta: [{ name: "robots", content: "noindex" }] }])?.title).toBe("My App");
    expect(mergeHeads([app, { title: "Certs" }])?.title).toBe("Certs · My App");
    // A title at the template's own level is the default.
    expect(mergeHeads([{ ...app, title: "Acme" }, {}])?.title).toBe("Acme");
    // The nearest template makes the default, over an outer title.
    expect(mergeHeads([{ title: "Acme" }, app, {}])?.title).toBe("My App");
  });

  it("leaves the title out when a string template has nothing to wrap", () => {
    expect(mergeHeads([{ titleTemplate: "%s | Acme" }, {}])?.title).toBeUndefined();
    expect(mergeHeads([{ title: "Acme" }, { titleTemplate: "%s | Docs" }, {}])?.title).toBe("Acme");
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
