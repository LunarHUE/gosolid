// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { applyHead, headTags, mergeHeads } from "./head.js";
import type { HeadDescriptor, HeadMeta } from "./index.js";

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

  it("keeps repeated tags of one level, in order", () => {
    const head: HeadDescriptor = {
      meta: [
        { property: "og:image", content: "/1.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image", content: "/2.png" },
        { property: "og:image:width", content: "1200" },
        { name: "theme-color", content: "white", media: "(prefers-color-scheme: light)" },
        { name: "theme-color", content: "black", media: "(prefers-color-scheme: dark)" },
      ],
      links: [
        { rel: "alternate", hreflang: "en", href: "/en" },
        { rel: "alternate", hreflang: "x-default", href: "/en" },
        { rel: "alternate", hreflang: "de", href: "/de" },
      ],
    };
    expect(mergeHeads([head])).toEqual(head);
    expect(mergeHeads([head, {}])).toEqual(head);
    expect(mergeHeads([{ meta: [{ property: "og:image", content: "/0.png" }] }, head])).toEqual(head);
  });

  it.each([
    [{ property: "og:title", content: "default" }, { property: "og:title", content: "page" }],
    [{ property: "og:description", content: "default" }, { property: "og:description", content: "page" }],
    [{ name: "description", content: "default" }, { name: "description", content: "page" }],
    [{ name: "robots", content: "index" }, { name: "robots", content: "noindex" }],
    [{ name: "viewport", content: "width=device-width" }, { name: "viewport", content: "width=1024" }],
    [{ name: "theme-color", content: "white", media: "print" }, { name: "theme-color", content: "black", media: "print" }],
    [{ "http-equiv": "refresh", content: "5" }, { "http-equiv": "refresh", content: "9" }],
    [{ "http-equiv": "content-security-policy", content: "default-src 'none'" }, { "http-equiv": "content-security-policy", content: "default-src 'self'" }],
    [{ charset: "latin1" }, { charset: "utf-8" }],
  ])("lets the last of one level win over a spread default: %o", (preset, own) => {
    const defaults: readonly HeadMeta[] = [preset, { name: "author", content: "Acme" }];
    const expected = [{ name: "author", content: "Acme" }, own];
    expect(mergeHeads([{ meta: [...defaults, own] }])?.meta).toEqual(expected);
    expect(mergeHeads([{ meta: [preset] }, { meta: [...defaults, own] }])?.meta).toEqual(expected);
  });

  it("replaces an outer theme-color for every media", () => {
    const colors = ["light", "dark"].map((scheme) => ({ name: "theme-color", content: scheme, media: `(prefers-color-scheme: ${scheme})` }));
    const red = { name: "theme-color", content: "red" };
    expect(mergeHeads([{ meta: colors }, { meta: [red] }])?.meta).toEqual([red]);
    expect(mergeHeads([{ meta: [red] }, { meta: colors }])?.meta).toEqual(colors);
  });

  it("keeps an outer og:image:width when a deeper level sets only og:image", () => {
    const width = { property: "og:image:width", content: "1200" };
    const image = { property: "og:image", content: "/page.png" };
    expect(mergeHeads([{ meta: [{ property: "og:image", content: "/layout.png" }, width] }, { meta: [image] }])?.meta).toEqual([width, image]);
  });

  it("replaces every outer tag with a deeper one's key", () => {
    const outer: HeadDescriptor = {
      meta: [{ property: "og:image", content: "/1.png" }, { property: "og:image", content: "/2.png" }, { name: "author", content: "Acme" }],
      links: [{ rel: "alternate", hreflang: "en", href: "/en", title: "outer" }, { rel: "alternate", hreflang: "x-default", href: "/en" }],
    };
    const inner: HeadDescriptor = { meta: [{ property: "og:image", content: "/3.png" }], links: [{ rel: "alternate", hreflang: "en", href: "/en", title: "inner" }] };
    expect(mergeHeads([outer, inner])).toEqual({
      meta: [{ name: "author", content: "Acme" }, { property: "og:image", content: "/3.png" }],
      links: [{ rel: "alternate", hreflang: "x-default", href: "/en" }, { rel: "alternate", hreflang: "en", href: "/en", title: "inner" }],
    });
  });

  it("drops a level's exact repeats of a link and all but its last canonical", () => {
    const icon = { rel: "icon", href: "/a.ico" };
    expect(mergeHeads([{ links: [{ rel: "canonical", href: "/a" }, icon, { href: icon.href, rel: icon.rel }, { rel: "canonical", href: "/b" }] }])?.links).toEqual([icon, { rel: "canonical", href: "/b" }]);
  });

  it("is undefined when no level has a head", () => {
    expect(mergeHeads([])).toBeUndefined();
    expect(mergeHeads([undefined, undefined])).toBeUndefined();
  });
});

describe("headTags", () => {
  it("gives a key only to repeats that something else comes before", () => {
    const image = { property: "og:image", content: "/x.png" };
    const width = { property: "og:image:width", content: "1200" };
    const keys = headTags({ meta: [image, image, width, image, image, width] }).map((tag) => tag.key);
    expect(keys.map((key) => key !== undefined)).toEqual([false, false, false, true, true, true]);
    expect(keys[3]).toBe(keys[4]);
    expect(keys[5]).not.toBe(keys[3]);
  });

  it("marks meta and link tags as the router's", () => {
    expect(headTags({ title: "t", meta: [{ name: "a", content: "b" }], links: [{ rel: "canonical", href: "/x" }] })).toEqual([
      { tag: "title", props: { children: "t" } },
      { tag: "meta", props: { name: "a", content: "b", "data-gosolid-head": "" } },
      { tag: "link", props: { rel: "canonical", href: "/x", "data-gosolid-head": "" } },
    ]);
  });
});

const hrefs = (doc: Document): (string | null)[] => Array.from(doc.querySelectorAll("link"), (link) => link.getAttribute("hreflang") ?? link.getAttribute("href"));
const css = (href: string): { rel: string; href: string } => ({ rel: "stylesheet", href });

describe("applyHead", () => {
  // Without exactOptionalPropertyTypes, an app can write `media: undefined`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const head = {
    meta: [{ name: "theme-color", content: "red", media: undefined }],
    links: [{ rel: "stylesheet", href: "/x.css", as: undefined, media: undefined, integrity: undefined }],
  } as unknown as HeadDescriptor;

  it("leaves undefined attributes out", () => {
    const doc = document.implementation.createHTMLDocument();
    applyHead(doc, head);
    expect(doc.head.innerHTML).toBe('<meta name="theme-color" content="red" data-gosolid-head=""><link rel="stylesheet" href="/x.css" data-gosolid-head="">');
  });

  it("keeps the server's link node across reordered and undefined attributes", () => {
    const doc = new DOMParser().parseFromString('<head><link href="/x.css" rel="stylesheet" data-gosolid-head=""></head>', "text/html");
    const link = doc.querySelector("link");
    applyHead(doc, head);
    applyHead(doc, head);
    expect(doc.querySelectorAll("link")).toHaveLength(1);
    expect(doc.querySelector("link")).toBe(link);
  });

  const en = { rel: "alternate", hreflang: "en", href: "/en" };
  const fallback = { rel: "alternate", hreflang: "x-default", href: "/en" };

  it("puts links in the head's order around the ones it keeps", () => {
    const doc = document.implementation.createHTMLDocument();
    applyHead(doc, { links: [fallback] });
    const node = doc.querySelector("link");
    applyHead(doc, { links: [en, fallback] });
    expect(hrefs(doc)).toEqual(["en", "x-default"]);
    expect(doc.querySelectorAll("link")[1]).toBe(node);
    applyHead(doc, { links: [fallback, en] });
    expect(hrefs(doc)).toEqual(["x-default", "en"]);
    expect(doc.querySelector("link")).toBe(node);
    applyHead(doc, { links: [en] });
    expect(hrefs(doc)).toEqual(["en"]);
  });

  it("never moves a stylesheet it keeps", () => {
    const doc = document.implementation.createHTMLDocument();
    applyHead(doc, { links: [css("/a.css"), css("/b.css")] });
    applyHead(doc, { links: [css("/b.css"), css("/new.css"), css("/a.css")] });
    expect(hrefs(doc)).toEqual(["/new.css", "/a.css", "/b.css"]);
  });
});

const parse = (head: string): Document => new DOMParser().parseFromString(`<head>${head}</head>`, "text/html");

/** The document the server sends for a route titled `title`. head.ssr.test.tsx checks these tags against Solid's. */
function serve(own: string | undefined, title: string | undefined): Document {
  if (title === undefined) return parse(own === undefined ? "" : `<title>${own}</title>`);
  return parse(`<title data-dh="title"${own === undefined ? "" : ` data-dhf="${own}"`}>${title}</title>`);
}

describe("the title applyHead leaves", () => {
  const string: HeadDescriptor = { titleTemplate: "%s | Acme" };
  const withTitle: HeadDescriptor = { title: "Acme", titleTemplate: "%s | Acme" };
  const withDefault: HeadDescriptor = { titleTemplate: (title) => (title === undefined ? "Acme" : `${title} | Acme`) };
  const pages: { readonly [path: string]: HeadDescriptor | undefined } = { "/reports": { title: "Reports" }, "/activity": undefined, "/bare": { titleTemplate: null } };

  // The setups of issue #403.
  describe.each([
    ["a string template, no <title> in Document", string, undefined, { "/activity": "", "/bare": "" }],
    ["a string template and a <title> in Document", string, "Acme", { "/activity": "Acme", "/bare": "Acme" }],
    ["a root title and a string template", withTitle, undefined, { "/activity": "Acme", "/bare": "Acme" }],
    ["a function template with a default", withDefault, undefined, { "/activity": "Acme", "/bare": "" }],
    ["a function template and another <title> in Document", withDefault, "Plain", { "/activity": "Acme", "/bare": "Plain" }],
    ["no root head and a <title> in Document", undefined, "Acme", { "/activity": "Acme", "/bare": "Acme" }],
  ])("with %s", (_setup, root, own, untitled) => {
    const headAt = (path: string): HeadDescriptor | undefined => mergeHeads([root, pages[path]]);
    const cold = (path: string): Document => {
      const doc = serve(own, headAt(path)?.title);
      applyHead(doc, headAt(path));
      return doc;
    };

    it.each(Object.entries(untitled))("is the cold load's on a navigation to %s", (path, expected) => {
      expect(cold(path).title).toBe(expected);
      const doc = cold("/reports");
      const reports = doc.title;
      expect(reports).toMatch(/^Reports/);
      // There and back twice, so the title put back isn't taken for a route's.
      for (let i = 0; i < 2; i += 1) {
        applyHead(doc, headAt(path));
        expect(doc.title).toBe(expected);
        applyHead(doc, headAt("/reports"));
        expect(doc.title).toBe(reports);
      }
    });

    it("is the cold load's when the visit starts on an untitled route", () => {
      const doc = cold("/activity");
      applyHead(doc, headAt("/reports"));
      applyHead(doc, headAt("/bare"));
      expect(doc.title).toBe(untitled["/bare"]);
      applyHead(doc, headAt("/activity"));
      expect(doc.title).toBe(untitled["/activity"]);
    });
  });

  it("goes back to the document's when a route without any head follows", () => {
    const doc = serve("Acme", "Reports");
    applyHead(doc, { title: "Reports" });
    applyHead(doc, undefined);
    expect(doc.title).toBe("Acme");
  });

  it("goes back to the document's after the app changed a route's title", () => {
    const doc = serve("Acme", "Inbox");
    applyHead(doc, { title: "Inbox" });
    doc.title = "(3) Inbox";
    applyHead(doc, undefined);
    expect(doc.title).toBe("Acme");
  });

  it("stays as the app set it while no route sets one", () => {
    const doc = serve("Acme", undefined);
    applyHead(doc, undefined);
    doc.title = "The app's";
    applyHead(doc, { meta: [] });
    expect(doc.title).toBe("The app's");
  });

  it("is kept apart for each document", () => {
    const [a, b] = [serve("A", undefined), serve("B", undefined)];
    for (const doc of [a, b]) applyHead(doc, { title: "Reports" });
    for (const doc of [a, b]) applyHead(doc, undefined);
    expect([a.title, b.title]).toEqual(["A", "B"]);
  });

  it("adds no <title> to a document that never had one", () => {
    const doc = serve(undefined, undefined);
    applyHead(doc, undefined);
    expect(doc.querySelector("title")).toBeNull();
  });
});
