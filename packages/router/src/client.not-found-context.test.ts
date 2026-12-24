// @vitest-environment jsdom
// Hydrates the pages not-found-context.ssr.test.tsx rendered, whose not-found
// page reads its own middleware's value unguarded, and navigates to more.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearClientCapabilities, defineClientCapability } from "./capabilities.js";
import { hydrateApp } from "./client.js";
import { routes, setCrashed } from "./fixtures/not-found-context-app.js";
import type { DataRead, DataStatus } from "./index.js";
import type { ClientRoute } from "./router.js";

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
const context = (value: object): Frame => ({ type: "context", context: value });
const flags = (id: string): object => ({ flags: { beta: true, id } });
const ok = (key: string): Frame => ({ type: "data", key, ok: true, data: { name: "loaded" } });
const missing = (key: string): Frame => ({ type: "data", key, ok: false, error: { code: "not_found" } });
const done: Frame = { type: "done" };

// What /_data answers next, by path, one chunk per frame.
let answers: Record<string, readonly Frame[]>;
const fetched = vi.fn<(url: string) => Promise<Response>>((url) => {
  const path = new URL(url, "http://x").searchParams.get("path") ?? "";
  // A route whose chunk is still loading sends the whole query.
  const frames = answers[path.replace(/\?.*/, "")];
  if (frames === undefined) return Promise.reject(new Error(`no answer for ${path}`));
  const first = frames[0]?.type === "status" ? [] : [{ type: "match", buildId: "b1", route: path, params: {} }];
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const frame of [...first, ...frames]) {
        controller.enqueue(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
        await Promise.resolve();
      }
      controller.close();
    },
  });
  return Promise.resolve(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
});

const lazyRoutes = (): readonly ClientRoute[] => routes.map(({ page, ...route }) => ({ ...route, page: async () => (typeof page === "function" ? page() : page) }));
const shown = (): (string | null)[] => [...document.querySelectorAll("h1, p")].map((node) => node.textContent);

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let dispose: (() => void) | undefined;

beforeEach(() => {
  answers = {};
  fetched.mockClear();
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("scrollTo", vi.fn<() => void>());
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  clearClientCapabilities();
  setCrashed(false);
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

/** Takes over the live key with a read of its own. */
function subscribeWith(status: () => DataStatus, value?: { readonly name: string }): void {
  // The hook of a capability Go doesn't declare is typed by the tests that do.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const read = { data: () => value, status, error: () => undefined, retry: () => {} } as unknown as DataRead<never>;
  defineClientCapability("live.get", { subscribe: () => read });
}

async function hydrate(file: string, url: string): Promise<void> {
  window.history.replaceState(null, "", url);
  serverPage(file);
  dispose = await hydrateApp({ routes: lazyRoutes() });
}

async function visit(url: string): Promise<void> {
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
}

describe("the not-found page's own middleware in the browser", () => {
  it.each([
    ["not-found-context.html", "/items/x", ["404 x beta=true"]],
    ["not-found-context-views.html", "/orgs/a?p=/orgs/b", ["A", "404 a beta=true", "B", "404 b beta=true"]],
  ])("hydrates %s without asking /_data", async (file, url, want) => {
    window.history.replaceState(null, "", url);
    serverPage(file);
    const nodes = [...document.querySelectorAll("h1, p")];
    dispose = await hydrateApp({ routes: lazyRoutes() });
    await settle();
    expect(shown()).toEqual(want);
    expect([...document.querySelectorAll("h1, p")]).toEqual(nodes);
    expect(document.title).toBe("404 beta=true");
    expect(fetched).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("shows the page for a key that failed after the shell", async () => {
    await hydrate("not-found-context-late.html", "/late/x");
    await settle();
    expect(shown()).toEqual(["404 x beta=true"]);
    expect(fetched).not.toHaveBeenCalled();
  });

  it("asks /_data when the middleware stopped the request after the shell", async () => {
    answers["/late/x"] = [context({}), context({}), { type: "status", status: 403 }];
    await hydrate("not-found-context-stopped.html", "/late/x");
    await settle();
    expect(shown()).toEqual(["The server answered 403."]);
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["status", { type: "status", status: 403 }, ["The server answered 403."]],
    ["redirect", { type: "redirect", location: "/" }, ["home"]],
    ["value", ok("item"), ["loaded"]],
    ["failure", missing("item"), ["404 x beta=true"]],
  ] as const)("keeps the fallback until /_data answers with a %s", async (kind, last, want) => {
    const release: (() => void)[] = [];
    const held = new Promise<void>((resolve) => release.push(resolve));
    answers["/"] = [done];
    // A miss the middleware lets through this time has its context.
    answers["/late/x"] = [context({}), ...(kind === "failure" ? [context(flags("x"))] : []), last, ...(kind === "value" || kind === "failure" ? [done] : [])];
    fetched.mockImplementationOnce(async (url) => {
      await held;
      return fetched(url);
    });
    await hydrate("not-found-context-stopped.html", "/late/x");
    await settle();
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual([]);
    expect(document.querySelector("#page")?.textContent).toBe("loading");
    release.forEach((answer) => answer());
    await settle();
    await settle();
    expect(shown()).toEqual(want);
    expect(document.querySelector("#page")?.textContent).not.toContain("loading");
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    ["a bare status frame", 403, (): Promise<Response> => Promise.resolve(new Response('{"type":"status","status":403}\n', { headers: { "content-type": "application/x-ndjson" } }))],
    ["an answer that isn't a stream", 503, (): Promise<Response> => Promise.resolve(new Response("down", { status: 503 }))],
  ])("shows the status of %s without the layout still waiting for data", async (_, status, respond) => {
    fetched.mockImplementationOnce(respond);
    await hydrate("not-found-context-stopped-layout.html", "/late-org/x");
    const outer = document.querySelector("h1");
    await settle();
    expect(document.querySelector("#page")?.textContent).toBe(`outerThe server answered ${status}.`);
    // The layout that needs nothing stays as it was.
    expect(document.querySelector("h1")).toBe(outer);
    expect(document.title).toBe(String(status));
    // Navigating back to the route brings the layout with its data.
    answers["/items/ok"] = [ok("item"), ok("extra"), done];
    await visit("/items/ok");
    answers["/late-org/x"] = [ok("$layout[2].item"), done];
    await visit("/late-org/x");
    expect(document.querySelector("#page")?.textContent).toBe("outerloadedpage");
    expect(error).not.toHaveBeenCalled();
  });

  // The first layout's own key is fine and the page's found nothing; the
  // second layout's own key is the one that found nothing.
  it.each([
    ["beside a page still waiting", "not-found-context-stopped-live.html", "/late-live/x", ""],
    ["whose own key found nothing", "not-found-context-stopped-live-layout.html", "/late-live-org/x", "outer"],
  ])("keeps a layout %s while its live read reconnects", async (_, file, url, before) => {
    const [status, setStatus] = createSignal<DataStatus>("success");
    subscribeWith(status, { name: "live" });
    const release: (() => void)[] = [];
    const held = new Promise<void>((resolve) => release.push(resolve));
    answers[url] = [{ type: "status", status: 403 }];
    fetched.mockImplementationOnce(async (asked) => {
      await held;
      return fetched(asked);
    });
    await hydrate(file, url);
    await settle();
    const page = document.querySelector("#page");
    const heading = document.querySelector("h1");
    expect(heading?.textContent).toBe("live success");
    setStatus("pending");
    await settle();
    expect(document.querySelector("h1")).toBe(heading);
    expect(heading?.textContent).toBe("live pending");
    release.forEach((answer) => answer());
    await settle();
    expect(document.querySelector("h1")).toBe(heading);
    expect(page?.textContent).toBe(`${before}live pendingThe server answered 403.`);
    expect(document.title).toBe("403");
    // It is still live.
    setStatus("success");
    await settle();
    expect(document.querySelector("h1")).toBe(heading);
    expect(page?.textContent).toBe(`${before}live successThe server answered 403.`);
    expect(error).not.toHaveBeenCalled();
  });

  it("shows the status without a layout whose live read never answered", async () => {
    subscribeWith(() => "pending");
    answers["/late-live-org/x"] = [{ type: "status", status: 403 }];
    await hydrate("not-found-context-stopped-live-layout.html", "/late-live-org/x");
    await settle();
    expect(document.querySelector("#page")?.textContent).toBe("outerThe server answered 403.");
  });

  it("shows the status of a retry that follows a failed one", async () => {
    fetched.mockImplementationOnce(() => Promise.reject(new Error("offline")));
    await hydrate("not-found-context-stopped-reset.html", "/late-reset/x");
    await settle();
    expect(shown()).toEqual([]);
    answers["/late-reset/x"] = [{ type: "status", status: 403 }];
    document.querySelector("button")?.click();
    await settle();
    expect(document.querySelector("#page")?.textContent).toBe("The server answered 403.");
  });

  it("resets error.tsx while /_data is still asked", async () => {
    const release: (() => void)[] = [];
    const held = new Promise<void>((resolve) => release.push(resolve));
    answers["/late-reset/x"] = [ok("item"), done];
    fetched.mockImplementationOnce(async (url) => {
      await held;
      return fetched(url);
    });
    await hydrate("not-found-context-stopped-reset.html", "/late-reset/x");
    await settle();
    setCrashed(true);
    await settle();
    const button = document.querySelector("button");
    expect(button?.textContent).toBe("crashed");
    setCrashed(false);
    const thrown: unknown[] = [];
    const caught = (event: ErrorEvent): void => {
      event.preventDefault();
      thrown.push(event.error);
    };
    window.addEventListener("error", caught);
    button?.click();
    window.removeEventListener("error", caught);
    await settle();
    expect(thrown).toEqual([]);
    expect(document.querySelector("#page")?.textContent).toBe("fineloading");
    // The load under way answers the key, so the reset starts no other.
    expect(fetched).toHaveBeenCalledTimes(1);
    release.forEach((answer) => answer());
    await settle();
    await settle();
    expect(shown()).toEqual(["fine", "loaded"]);
  });

  it("shows the page on navigations, and leaves it again", async () => {
    await hydrate("not-found-context.html", "/items/x");
    // An empty context goes first when no data did.
    answers["/items/y"] = [context({}), context(flags("y")), missing("item"), ok("extra"), done];
    await visit("/items/y");
    expect(shown()).toEqual(["404 y beta=true"]);
    answers["/items/z"] = [ok("extra"), context(flags("z")), missing("item"), done];
    await visit("/items/z");
    expect(shown()).toEqual(["404 z beta=true"]);
    // Both views: neither tenant nor flags cross over.
    answers["/orgs/a"] = [context({ tenant: { name: "A" } }), context({ tenant: { name: "A" }, ...flags("a") }), missing("item"), ok("extra"), done];
    answers["/orgs/b"] = [context({ tenant: { name: "B" } }), ok("extra"), context({ tenant: { name: "B" }, ...flags("b") }), missing("item"), done];
    await visit("/orgs/a?p=/orgs/b");
    expect(shown()).toEqual(["A", "404 a beta=true", "B", "404 b beta=true"]);
    // A path nothing matches carries the page's context as its own.
    answers["/nowhere"] = [context(flags("")), done];
    await visit("/nowhere");
    expect(shown()).toEqual(["404  beta=true"]);
    answers["/items/ok"] = [ok("item"), missing("extra"), done];
    await visit("/items/ok");
    expect(shown()).toEqual(["loaded|gosolid[GS601]: not_found"]);
    expect(error).not.toHaveBeenCalled();
  });

  it("uses the route's context when the stream has no other, as from an older server", async () => {
    await hydrate("not-found-context.html", "/items/x");
    answers["/items/y"] = [context(flags("root")), missing("item"), ok("extra"), done];
    await visit("/items/y");
    expect(shown()).toEqual(["404 root beta=true"]);
  });

  it("follows the redirect or status of that middleware", async () => {
    await hydrate("not-found-context.html", "/items/x");
    answers["/items/y"] = [context({}), context({}), { type: "status", status: 403 }];
    await visit("/items/y");
    expect(shown()).toEqual(["The server answered 403."]);
    answers["/"] = [done];
    answers["/items/z"] = [ok("extra"), context({}), { type: "redirect", location: "/" }];
    await visit("/items/z");
    await settle();
    expect(shown()).toEqual(["home"]);
  });
});
