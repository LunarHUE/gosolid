import { describe, expectTypeOf, it } from "vitest";
import type { HeadDescriptor, HeadLink, HeadMeta } from "./index.js";

describe("HeadMeta", () => {
  it("takes each kind of meta tag", () => {
    const tags: HeadMeta[] = [
      { name: "description", content: "Fleet" },
      { name: "theme-color", content: "#000", media: "(prefers-color-scheme: dark)" },
      { name: "x-custom", content: "any name passes" },
      { property: "og:title", content: "Home" },
      { "http-equiv": "refresh", content: "5" },
      { charset: "utf-8" },
    ];
    expectTypeOf(tags).toEqualTypeOf<HeadMeta[]>();
  });

  it("autocompletes common names", () => {
    expectTypeOf<"description">().toExtend<Extract<HeadMeta, { name: unknown }>["name"]>();
    expectTypeOf<"og:image">().toExtend<Extract<HeadMeta, { property: unknown }>["property"]>();
  });

  it("needs content beside name, property and http-equiv", () => {
    expectTypeOf<{ name: "description" }>().not.toExtend<HeadMeta>();
    // @ts-expect-error content is missing
    const noContent: HeadMeta = { name: "description" };
    // @ts-expect-error content is missing
    const noOgContent: HeadMeta = { property: "og:title" };
    // @ts-expect-error not a meta attribute
    const unknown: HeadMeta = { nmae: "description", content: "x" };
    void [noContent, noOgContent, unknown];
  });
});

describe("HeadLink", () => {
  it("takes the common attributes", () => {
    const links: HeadLink[] = [
      { rel: "canonical", href: "https://acme.test/" },
      { rel: "preload", href: "/font.woff2", as: "font", type: "font/woff2", crossorigin: "anonymous" },
      { rel: "icon", href: "/icon.png", sizes: "32x32" },
      { rel: "alternate", href: "/de", hreflang: "de" },
      { rel: "stylesheet", href: "/x.css", integrity: "sha384-abc", fetchpriority: "high" },
    ];
    expectTypeOf(links).toEqualTypeOf<HeadLink[]>();
  });

  it("needs rel and href, as strings", () => {
    expectTypeOf<{ rel: "canonical" }>().not.toExtend<HeadLink>();
    // @ts-expect-error href is missing
    const noHref: HeadLink = { rel: "canonical" };
    // @ts-expect-error attributes are strings
    const numeric: HeadLink = { rel: "icon", href: "/i.png", sizes: 32 };
    // @ts-expect-error an attribute is a string, never undefined
    const unset: HeadLink = { rel: "icon", href: "/i.png", integrity: undefined };
    // @ts-expect-error a misspelled attribute
    const typo: HeadLink = { rel: "icon", herf: "/i.png" };
    void [noHref, numeric, unset, typo];
  });
});

describe("HeadDescriptor", () => {
  it("takes a string or function template, or null to opt out", () => {
    const heads: HeadDescriptor[] = [
      { titleTemplate: "%s · My App" },
      { titleTemplate: (title) => (title === undefined ? "My App" : `${title} · My App`) },
      { title: "Sign in", titleTemplate: null },
    ];
    expectTypeOf(heads).toEqualTypeOf<HeadDescriptor[]>();
  });

  it("makes a function template handle a missing title", () => {
    expectTypeOf<(title: string) => string>().not.toExtend<HeadDescriptor["titleTemplate"]>();
    // @ts-expect-error the template gets undefined when no route sets a title
    const strict: HeadDescriptor = { titleTemplate: (title: string) => `${title} · My App` };
    // @ts-expect-error a template returns a string
    const numeric: HeadDescriptor = { titleTemplate: () => 1 };
    void [strict, numeric];
  });

  it("catches a misspelled key", () => {
    expectTypeOf<{ titel: string }>().not.toExtend<Required<Pick<HeadDescriptor, "title">>>();
    // @ts-expect-error titel is not a key
    const typo: HeadDescriptor = { titel: "Home" };
    void typo;
  });
});
