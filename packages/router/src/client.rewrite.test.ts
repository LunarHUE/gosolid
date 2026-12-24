// @vitest-environment jsdom
// Hydrates the page rewrite.ssr.test.tsx rendered for /items/new?ref=promo,
// at the URL the browser kept.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { classCases, routes, showFresh } from "./fixtures/rewrite-app.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(): void {
  const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures/rewrite.html"), "utf8"), "text/html");
  document.body.replaceChildren(...parsed.body.children);
  for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

function anchor(id: string): HTMLAnchorElement {
  const found = document.querySelector<HTMLAnchorElement>(`a#${id}`);
  if (found === null) throw new Error(`no a#${id} on the page`);
  return found;
}

/** What a link shows of the location: its classes, `aria-current` and whether it has `data-active`. */
const shown = (id: string): readonly unknown[] => [new Set(anchor(id).classList), anchor(id).getAttribute("aria-current"), anchor(id).hasAttribute("data-active")];

const classSet = (id: string): unknown => new Set(anchor(id).classList);

const caseClasses = (prefix: string): unknown =>
  Object.keys(classCases).flatMap((name) => ["old", "new"].map((id) => [name, id, anchor(`${prefix}-${name}-${id}`).hasAttribute("class"), classSet(`${prefix}-${name}-${id}`)]));

/** Compares every hydrated link of `classCases` with the same link rendered from scratch. */
async function expectFreshClasses(): Promise<void> {
  showFresh(true);
  await settle();
  expect(caseClasses("case")).toEqual(caseClasses("fresh"));
  showFresh(false);
  await settle();
}

let dispose: (() => void) | undefined;

async function hydrateAt(url: string): Promise<void> {
  window.history.replaceState(null, "", url);
  serverPage();
  dispose = await hydrateApp({ routes });
  await settle();
}

afterEach(() => {
  showFresh(false);
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("hydrating a page Go rendered under a rewrite", () => {
  it("points `.` links at the browser's URL, and keeps them there after a click", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    window.history.replaceState(null, "", "/items/old");
    serverPage();
    const floor = anchor("floor");
    expect(floor.getAttribute("href")).toBe("/items/new?ref=promo&floor=2");
    dispose = await hydrateApp({ routes });
    await settle();

    expect(anchor("floor")).toBe(floor);
    expect(floor.getAttribute("href")).toBe("/items/old?floor=2");
    expect(anchor("hash").getAttribute("href")).toBe("/items/old#top");

    floor.click();
    await settle();
    expect(window.location.pathname + window.location.search).toBe("/items/old?floor=2");
    expect(floor.getAttribute("href")).toBe("/items/old?floor=2");
    expect(anchor("hash").getAttribute("href")).toBe("/items/old?floor=2#top");
    expect(warn).not.toHaveBeenCalled();
  });

  it("marks the links to the browser's URL active", async () => {
    await hydrateAt("/items/old");
    expect(shown("old")).toEqual([new Set(["now", "on"]), "page", true]);
    expect(shown("new")).toEqual([new Set(["off"]), null, false]);
    expect(shown("old-string")).toEqual([new Set(["now", "on", "tab"]), "page", true]);
    expect(shown("new-object")).toEqual([new Set(["off", "tab"]), null, false]);
    expect(shown("own-current")).toEqual([new Set(["now", "on"]), "step", true]);
  });

  it("follows later navigations from there", async () => {
    await hydrateAt("/items/old");
    anchor("new").click();
    await settle();
    expect(window.location.pathname).toBe("/items/new");
    expect(anchor("floor").getAttribute("href")).toBe("/items/new?floor=2");
    expect(shown("old")).toEqual([new Set(["off"]), null, false]);
    expect(shown("new")).toEqual([new Set(["now", "on"]), "page", true]);
    expect(shown("new-object")).toEqual([new Set(["now", "on", "tab"]), "page", true]);
  });

  it("gives links the classes a fresh render has, whatever their own `class` shares with the state's", async () => {
    await hydrateAt("/items/old");
    await expectFreshClasses();
    for (const name of ["array", "object", "joined-key"]) {
      expect(classSet(`case-${name}-new`)).toEqual(new Set(["tab", "on", "off"]));
      expect(classSet(`case-${name}-off-old`)).toEqual(new Set(["tab", "off", "on", "now"]));
    }
    expect(classSet("case-active-only-new")).toEqual(new Set(["tab", "on"]));
    expect(classSet("case-inactive-only-old")).toEqual(new Set(["tab", "off"]));

    for (const id of ["new", "old"]) {
      anchor(id).click();
      await settle();
      expect(window.location.pathname).toBe(`/items/${id}`);
      await expectFreshClasses();
    }
  });

  it("writes nothing when the browser is at the URL the server rendered", async () => {
    const write = vi.spyOn(Element.prototype, "setAttribute");
    await hydrateAt("/items/new?ref=promo");
    expect(write.mock.contexts.filter((node) => node instanceof HTMLAnchorElement)).toEqual([]);
    expect(anchor("floor").getAttribute("href")).toBe("/items/new?ref=promo&floor=2");
  });
});
