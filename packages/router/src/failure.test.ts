// @vitest-environment jsdom
// Loader failures in the browser: hydrating the pages failure.ssr.test.tsx
// rendered, and navigating to a route whose loader fails.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { routes } from "./fixtures/failure-app.js";
import { createSharedDataCache, type ClientRoute } from "./router.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(file: string): void {
  const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"), "text/html");
  document.body.replaceChildren(...parsed.body.children);
  for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

type Frame = { readonly type: string; readonly [field: string]: unknown };
const ok = (key: string): Frame => ({ type: "data", key, ok: true, data: { hostname: `${key}!` } });
const failed = (key: string, code: string): Frame => ({ type: "data", key, ok: false, error: { code } });
const layouts = ["$layout[0].site", "$layout[1].nav"].map(ok);

// What /_data answers next, by path. Each test says.
let answers: Record<string, readonly Frame[]>;
const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
  const frames = answers[new URL(url, "http://x").searchParams.get("path") ?? ""];
  if (frames === undefined) return Promise.reject(new Error("offline"));
  const last = frames.at(-1)?.type === "redirect" ? [] : [{ type: "done" }];
  const lines = [{ type: "match", buildId: "b1", route: "r", params: {} }, ...frames, ...last];
  return Promise.resolve(new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
});

const lazyRoutes = (): readonly ClientRoute[] => routes.map(({ page, ...route }) => ({ ...route, page: async () => (typeof page === "function" ? page() : page) }));
const one = (selector: string): Element | null => document.querySelector(selector);

let warn: ReturnType<typeof vi.spyOn>;
let dispose: (() => void) | undefined;

beforeEach(() => {
  answers = {};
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

async function hydrate(file: string, path = "/items/i1"): Promise<void> {
  window.history.replaceState(null, "", path);
  serverPage(file);
  dispose = await hydrateApp({ routes: lazyRoutes() });
}

// Starts from a page that loaded, and moves to /items/i2.
async function go(frames: readonly Frame[]): Promise<void> {
  await hydrate("failure-optional.html");
  await settle();
  answers["/items/i2"] = frames;
  answers["/items/i3"] = [ok("item"), ok("extra"), ok("slow")];
  window.history.pushState(null, "", "/items/i2");
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
}

describe("hydrating a page with a failed loader", () => {
  it.each([
    ["failure-missing.html", ".missing", "Nothing here. Try $not-found.popular!."],
    ["failure-error.html", ".item-error", "gosolid[GS601]: loader_failed"],
    ["failure-layout.html", ".root-error", "gosolid[GS601]: timeout"],
    ["failure-optional.html", ".extra", "failed: gosolid[GS601]: not_found"],
    ["failure-side.html", "aside [role=alert]", "Something went wrong."],
  ])("adopts %s and asks for nothing", async (file, selector, content) => {
    window.history.replaceState(null, "", "/items/i1");
    serverPage(file);
    const [shown, nav] = [one(selector), one(".nav")];
    expect(shown?.textContent).toBe(content);
    dispose = await hydrateApp({ routes: lazyRoutes() });
    await settle();
    expect(one(selector)).toBe(shown);
    expect(one(selector)?.textContent).toBe(content);
    expect(one(".nav")).toBe(nav);
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it("loads the page again on error.tsx's reset", async () => {
    await hydrate("failure-error.html");
    answers["/items/i1"] = [...layouts, ok("item"), ok("extra"), ok("slow")];
    const nav = one(".nav");
    document.querySelector<HTMLButtonElement>(".item-error")?.click();
    await settle();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(one(".item-error")).toBeNull();
    expect(one(".name")?.textContent).toBe("item!");
    expect(one(".nav")).toBe(nav);
    expect(document.title).toBe("Item");
  });

  it.each([
    ["failure-late.html", ".item-error"],
    ["failure-late-missing.html", ".missing"],
  ])("recovers from the late failure of %s in its own level", async (file, selector) => {
    window.history.replaceState(null, "", "/items/i1");
    serverPage(file);
    const [site, nav] = [one(".site"), one(".nav")];
    dispose = await hydrateApp({ routes: lazyRoutes() });
    await settle();
    expect(one(selector)).not.toBeNull();
    expect(one(".item")).toBeNull();
    expect(one(".site")).toBe(site);
    expect(one(".nav")).toBe(nav);
    expect(one(".side")?.textContent).toBe("side!");
    expect(fetch).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("navigating to a route whose loader fails", () => {
  it("shows the not-found page when a required key finds nothing, and leaves it again", async () => {
    await go([failed("item", "not_found"), ok("extra"), ok("slow"), ok("$not-found.popular")]);
    expect(one(".missing")?.textContent).toBe("Nothing here. Try $not-found.popular!.");
    expect(one(".item")).toBeNull();
    expect(one(".nav")?.textContent).toBe("$layout[1].nav!");
    expect(document.title).toBe("Not found");
    expect(fetch).toHaveBeenCalledTimes(1);

    window.history.pushState(null, "", "/items/i3");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(one(".missing")).toBeNull();
    expect(one(".name")?.textContent).toBe("item!");
  });

  it("shows the nearest error.tsx for any other failure, a failed request included", async () => {
    const nav = "$layout[1].nav!";
    await go([ok("extra"), ok("slow"), failed("item", "timeout")]);
    expect(one(".item-error")?.textContent).toBe("gosolid[GS601]: timeout");
    expect(one(".nav")?.textContent).toBe(nav);

    window.history.pushState(null, "", "/items/offline");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(one(".item-error")?.textContent).toBe("gosolid[GS601]: network_error");
  });

  it("keeps an optional key's failure on its read", async () => {
    await go([ok("item"), failed("extra", "loader_failed"), ok("slow")]);
    expect(one(".name")?.textContent).toBe("item!");
    expect(one(".extra")?.textContent).toBe("failed: gosolid[GS601]: loader_failed");
  });

  it("follows a loader's redirect, even after other keys came in", async () => {
    answers["/"] = layouts.slice(0, 1);
    await go([ok("item"), { type: "redirect", location: "/" }]);
    await settle();
    expect(window.location.pathname).toBe("/");
    expect(one(".home")).not.toBeNull();
  });
});

describe("createSharedDataCache with failures", () => {
  it("settles a seeded failure without a request, until a retry", async () => {
    const cache = createSharedDataCache({ fetch });
    cache.seed("/x", { a: 1 }, { b: "forbidden" });
    const entry = cache.acquire("/x");
    const read = entry.client.createDataRead("b");
    flush();
    expect(read.status()).toBe("error");
    expect(read.error()).toMatchObject({ code: "forbidden", message: "gosolid[GS601]: forbidden" });
    expect(fetch).not.toHaveBeenCalled();
    answers["/x"] = [ok("a"), ok("b")];
    read.retry();
    await settle();
    expect(read.status()).toBe("success");
  });
});
