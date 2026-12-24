// @vitest-environment jsdom
// Hydrates the pages settled.ssr.test.tsx rendered: the nodes that say how a
// read ended stay as the server sent them, and agree with the read.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { routes } from "./fixtures/settled-app.js";

const fetch = vi.fn<(url: string) => Promise<Response>>(() => Promise.reject(new Error("offline")));
const one = (selector: string): Element | null => document.querySelector(selector);

let warn: ReturnType<typeof vi.spyOn>;
let dispose: (() => void) | undefined;

function serverPage(file: string, path: string): void {
  window.history.replaceState(null, "", path);
  const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"), "text/html");
  document.body.replaceChildren(...parsed.body.children);
  for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

async function hydrate(): Promise<void> {
  dispose = await hydrateApp({ routes });
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

beforeEach(() => {
  fetch.mockClear();
  vi.stubGlobal("fetch", fetch);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("hydrating a page whose loaders answered late", () => {
  it.each([
    ["settled-ok.html", { ".bare-status": "success", ".bare-ready": "ready", ".slow-status": "success", ".extra-data": "extra! success", ".adapted": "adapted! success no error" }],
    ["settled-optional.html", { ".bare-status": "success", ".slow-status": "success", ".extra-error": "gosolid[GS601]: loader_failed error", ".adapted": "none error gosolid[GS601]: not_found" }],
  ])("adopts %s and asks for nothing", async (file, expected) => {
    serverPage(file, "/");
    const before = Object.keys(expected).map(one);
    await hydrate();
    expect(Object.keys(expected).map(one)).toEqual(before);
    expect(Object.fromEntries(Object.keys(expected).map((selector) => [selector, one(selector)?.textContent]))).toEqual(expected);
    expect(document.querySelectorAll("[class$=-loading], .bare-spinner")).toHaveLength(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("takes the fallback away from a boundary that failed for another reason", async () => {
    serverPage("settled-browser.html", "/browser");
    await hydrate();
    expect(one(".browser-data")?.textContent).toBe("slow!");
    expect(document.querySelectorAll(".frame > *")).toHaveLength(3);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ["settled-required.html", ".page-error", "gosolid[GS601]: loader_failed"],
    ["settled-missing.html", ".page-error", "gosolid[GS601]: not_found"],
    ["settled-merged.html", ".page-error", "gosolid[GS601]: not_found"],
  ])("goes from the fallback of %s straight to the failure", async (file, selector, content) => {
    serverPage(file, "/whole");
    expect(one(".whole-loading")).not.toBeNull();
    const seen = new Set<string>();
    const observer = new MutationObserver((records) => {
      for (const node of records.flatMap((record) => [...record.addedNodes])) if (node instanceof Element) seen.add(node.className);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    await hydrate();
    observer.disconnect();
    expect(one(selector)?.textContent).toBe(content);
    expect(one(".whole-loading")).toBeNull();
    expect(seen).not.toContain("whole-empty");
    expect([...document.querySelectorAll(".frame > *")].map((node) => node.className)).toEqual(["head", "page-error", "foot"]);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});
