// @vitest-environment jsdom
// Hydrates the page view-context.ssr.test.tsx rendered at /teams/a?p=/orgs/b,
// where the page is tenant A's, the drawer B's and the side view nobody's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp, type HydrateAppOptions } from "./client.js";
import { handles, late, outside, routes } from "./fixtures/view-context-app.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(edit: (html: string) => string = (html) => html, file = "view-context.html"): void {
  const html = edit(readFileSync(join(import.meta.dirname, "fixtures", file), "utf8"));
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.body.replaceChildren(...parsed.body.children);
  for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

const shown = (): (string | null)[] => ["page", "drawer", "side"].map((id) => document.querySelector(`#${id} p`)?.textContent ?? null);

// Hydration keeps the server's text whatever the client computes, so the
// contexts the pages get on the client are read apart from the text.
const contexts = (): unknown[] => ["page", "drawer", "side"].map((name) => handles[name]?.context());

const a = { tenant: { name: "A" } };
const b = { tenant: { name: "B" } };

const fetched = vi.fn<(url: string) => Promise<Response>>();
const answerC = async (url: string): Promise<Response> => {
  const path = new URL(url, "http://x").searchParams.get("path") ?? "";
  const frames = [
    { type: "match", buildId: "b1", route: path, params: {} },
    { type: "context", context: { tenant: { name: "C" } } },
    { type: "done" },
  ];
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
};

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState(null, "", "/teams/a?p=/orgs/b");
  fetched.mockReset();
  fetched.mockImplementation(answerC);
  vi.stubGlobal("fetch", fetched);
  vi.stubGlobal("scrollTo", vi.fn<() => void>());
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  for (const name of Object.keys(handles)) Reflect.deleteProperty(handles, name);
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

async function visit(url: string): Promise<void> {
  window.history.pushState(null, "", url);
  window.dispatchEvent(new PopStateEvent("popstate"));
  await settle();
}

describe("hydrateApp with a context per view", () => {
  it("keeps each view's tenant without asking /_data", async () => {
    serverPage();
    const nodes = [...document.querySelectorAll("p")];
    const dispose = await hydrateApp({ routes });
    await settle();
    expect(shown()).toEqual(["a A", "b B", "plain "]);
    expect(contexts()).toEqual([a, b, {}]);
    expect([...document.querySelectorAll("p")]).toEqual(nodes);
    expect(warn).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    dispose();
  });

  it("moves to the context /_data sends, and back to the server's", async () => {
    serverPage();
    const dispose = await hydrateApp({ routes });
    await settle();
    await visit("/teams/a?p=/orgs/c");
    expect(shown()).toEqual(["a A", "c C", "plain "]);
    await visit("/teams/a?p=/orgs/b");
    expect(shown()).toEqual(["a A", "b B", "plain "]);
    // The page takes over the path the drawer was rendered at.
    await visit("/orgs/b");
    expect(shown()).toEqual(["b B", null, "plain "]);
    expect(fetched).toHaveBeenCalledTimes(1);
    dispose();
  });

  it("uses the page's context on a page that carries no view contexts, as one from an older server", async () => {
    serverPage((html) => html.replace("gosolid:view-contexts", "gosolid:unknown"));
    const dispose = await hydrateApp({ routes });
    await settle();
    expect(contexts()).toEqual([a, a, a]);
    dispose();
  });

  it("hydrates a drawer on the page's own path from the page's data", async () => {
    window.history.replaceState(null, "", "/metered/a?p=/metered/a");
    serverPage(undefined, "view-context-shared.html");
    const nodes = [...document.querySelectorAll("p")];
    const dispose = await hydrateApp({ routes });
    await settle();
    expect(shown()).toEqual(["a|A|loaded", "a|A|loaded", "plain "]);
    expect(contexts()).toEqual([a, a, {}]);
    expect([...document.querySelectorAll("p")]).toEqual(nodes);
    expect(warn).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();
    dispose();
  });

  it("gives the page none of what a drawer on its path was rendered with", async () => {
    window.history.replaceState(null, "", "/metered/a?tenant=a&p=%2Fmetered%2Fa%3Ftenant%3Db");
    serverPage(undefined, "view-context-shared.html");
    const nodes = [...document.querySelectorAll("p")];
    const dispose = await hydrateApp({ routes });
    await settle();
    expect(shown()).toEqual(["a|A|loaded", "a|A|loaded", "plain "]);
    expect([...document.querySelectorAll("p")]).toEqual(nodes);
    expect(warn).not.toHaveBeenCalled();
    expect(fetched).not.toHaveBeenCalled();

    fetched.mockImplementation(async () => {
      const frames = [
        { type: "match", buildId: "b1", route: "/metered/[id]", params: { id: "a" } },
        { type: "context", context: { tenant: { name: "nobody" } } },
        { type: "data", key: "item", ok: true, data: { name: "fresh" } },
        { type: "done" },
      ];
      return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
    });
    await visit("/metered/a?tenant=b");
    expect(shown()).toEqual(["a|nobody|fresh", null, "plain "]);
    expect(fetched).toHaveBeenCalledTimes(1);
    dispose();
  });

  // The page's history hands the drawer the raw path in the first two.
  it.each(["caf%C3%A9", "café", "caf%25C3%25A9"])("adopts the server's context and data for ?p=/items/%s", async (value) => {
    window.history.replaceState(null, "", `/teams/a?p=/items/${value}`);
    serverPage(undefined, "view-context-escaped.html");
    const dispose = await hydrateApp({ routes });
    await settle();
    expect(shown()).toEqual(["a A", "café|B|loaded", "plain "]);
    expect(contexts()).toEqual([a, b, {}]);
    expect(fetched).not.toHaveBeenCalled();
    // The other spelling is the same entry.
    await visit("/teams/a?p=/items/caf%25C3%25A9&again");
    expect(contexts()).toEqual([a, b, {}]);
    expect(fetched).not.toHaveBeenCalled();
    dispose();
  });
});

interface Pending {
  readonly promise: Promise<Response>;
  readonly resolve: (response: Response) => void;
  readonly reject: (error: Error) => void;
}

const ignore = (): void => {};

function pending(): Pending {
  let resolve: Pending["resolve"] = ignore;
  let reject: Pending["reject"] = ignore;
  const promise = new Promise<Response>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

type Answer = { readonly tenant?: string; readonly status?: number; readonly redirect?: string };

const text = (id: string): string => document.querySelector(`#${id}`)?.textContent ?? "";

async function retry(): Promise<void> {
  document.querySelector<HTMLButtonElement>("#drawer button")?.click();
  await settle();
}

const requests: string[] = [];
const answers = new Map<string, Pending>();

const waitingFor = (path: string): Pending => {
  const found = answers.get(path) ?? pending();
  answers.set(path, found);
  return found;
};

/** Answers the request for `path`, those to come too, as Go would. */
async function answer(path: string, { tenant, status, redirect }: Answer): Promise<void> {
  const end =
    status !== undefined
      ? [{ type: "status", status }]
      : redirect !== undefined
        ? [{ type: "redirect", location: redirect }]
        : [...(tenant === undefined ? [] : [{ type: "context", context: { tenant: { name: tenant } } }]), { type: "data", key: "$layout[1].site", ok: true, data: 1 }, { type: "done" }];
  const frames = [{ type: "match", buildId: "b1", route: path, params: {} }, ...end].map((frame) => `${JSON.stringify(frame)}\n`).join("");
  waitingFor(path).resolve(new Response(frames, { headers: { "content-type": "application/x-ndjson" } }));
  await settle();
}

async function fail(path: string): Promise<void> {
  waitingFor(path).reject(new Error("offline"));
  await settle();
  answers.delete(path);
}

const drawerContext = (): unknown => outside.router?.view("drawer")?.context();

/**
 * Hydrates /strict/a with a drawer at /strict/b, whose modules are in, up to
 * its request. Call the function it returns last: it checks the page and the console.
 */
async function hydrateDrawer(options: Partial<HydrateAppOptions> = {}): Promise<() => void> {
  requests.length = 0;
  answers.clear();
  vi.stubGlobal("fetch", (url: string) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    requests.push(path);
    return waitingFor(path).promise;
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  window.history.replaceState(null, "", "/strict/a?p=/strict/b");
  serverPage(undefined, "view-context-unlisted.html");
  const nodes = [...document.querySelectorAll("p, h2, i")];
  const dispose = await hydrateApp({ routes, ...options });
  await settle();
  // It hydrates the fallback the server rendered, and nothing else moves.
  expect(text("drawer")).toBe("waiting");
  expect([...document.querySelectorAll("p, h2, i")]).toEqual(nodes);
  expect(handles["drawer"]).toBeUndefined();
  expect(requests).toEqual(["/strict/b"]);
  return () => {
    expect(text("page")).toBe("Aa A");
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    dispose();
  };
}

describe("a view Go doesn't know of", () => {
  it("mounts its route once its own context is in, with one request", async () => {
    const finish = await hydrateDrawer();
    await answer("/strict/b", { tenant: "B" });
    expect(text("drawer")).toBe("Bb B");
    expect(contexts()).toEqual([a, b, {}]);
    expect(requests).toEqual(["/strict/b"]);
    finish();
  });

  it("shows the failure of a load that brought no context, and mounts after a retry", async () => {
    const finish = await hydrateDrawer();
    await fail("/strict/b");
    expect(text("drawer")).toMatch(/^failed: .*Retry$/);
    expect(requests).toEqual(["/strict/b"]);
    await retry();
    expect(requests).toEqual(["/strict/b", "/strict/b"]);
    await answer("/strict/b", { tenant: "B" });
    expect(text("drawer")).toBe("Bb B");
    finish();
  });

  it("shows the status of a load the middleware stopped, without the route's layouts", async () => {
    const finish = await hydrateDrawer();
    await answer("/strict/b", { status: 403 });
    expect(text("drawer")).toBe("denied 403");
    finish();
  });

  it("shows the status when a retry is stopped", async () => {
    const finish = await hydrateDrawer();
    await fail("/strict/b");
    await retry();
    await answer("/strict/b", { status: 403 });
    expect(text("drawer")).toBe("denied 403");
    finish();
  });

  it("follows a redirect and waits for that path's context", async () => {
    const finish = await hydrateDrawer();
    await answer("/strict/b", { redirect: "/orgs/c" });
    expect(text("drawer")).toBe("waiting");
    await answer("/orgs/c", { tenant: "C" });
    expect(text("drawer")).toBe("c C");
    expect(requests).toEqual(["/strict/b", "/orgs/c"]);
    finish();
  });

  it("mounts a route whose middleware gives nothing", async () => {
    const finish = await hydrateDrawer();
    await visit("/strict/a?p=/");
    await answer("/", {});
    expect(text("drawer")).toBe("plain ");
    finish();
  });

  it("keeps the route before on screen until the next one's context is in", async () => {
    const finish = await hydrateDrawer();
    await answer("/strict/b", { tenant: "B" });
    // The layout's data is in the cache already, which must not count as an answer.
    await visit("/strict/a?p=/strict/c");
    expect(text("drawer")).toBe("Bb B");
    await answer("/strict/c", { tenant: "C" });
    expect(text("drawer")).toBe("Cc C");
    expect(requests).toEqual(["/strict/b", "/strict/c"]);
    finish();
  });

  it("holds a view first mounted after hydration, and shares its request with the drawer", async () => {
    const finish = await hydrateDrawer();
    late.open?.("/strict/b");
    await settle();
    expect(text("late")).toBe("waiting");
    await answer("/strict/b", { tenant: "B" });
    expect([text("late"), text("drawer")]).toEqual(["Bb B", "Bb B"]);
    expect(requests).toEqual(["/strict/b"]);
    finish();
  });

  it("mounts a late view at once on the page's path", async () => {
    const finish = await hydrateDrawer();
    late.open?.("/strict/a");
    flush();
    expect(text("late")).toBe("Aa A");
    expect(requests).toEqual(["/strict/b"]);
    finish();
  });

  it("keeps the page's context from the fallback, the status and view() while it has none", async () => {
    const finish = await hydrateDrawer();
    expect([...(outside.read ?? []), drawerContext()]).toEqual([{}, {}]);
    outside.read = [];
    await answer("/strict/b", { status: 403 });
    expect(text("drawer")).toBe("denied 403");
    expect([...(outside.read ?? []), drawerContext()]).toEqual([{}, {}]);
    finish();
  });

  it("loads again on revalidate() after a redirect the app handled itself", async () => {
    const onRedirect = vi.fn<(location: string, path: string) => void>();
    const finish = await hydrateDrawer({ onRedirect });
    await answer("/strict/b", { redirect: "/login" });
    expect(onRedirect.mock.calls).toEqual([["/login", "/strict/b"]]);
    expect(text("drawer")).toBe("waiting");
    answers.clear();
    void outside.router?.revalidate("/strict/b");
    await settle();
    expect(requests).toEqual(["/strict/b", "/strict/b"]);
    await answer("/strict/b", { tenant: "B" });
    expect(text("drawer")).toBe("Bb B");
    expect(requests).toEqual(["/strict/b", "/strict/b"]);
    finish();
  });

  it("does the same for a path it moved to while waiting", async () => {
    const finish = await hydrateDrawer({ onRedirect: () => {} });
    await visit("/strict/a?p=/strict/c");
    await answer("/strict/c", { redirect: "/login" });
    answers.clear();
    void outside.router?.revalidate();
    await settle();
    await answer("/strict/c", { tenant: "C" });
    expect(text("drawer")).toBe("Cc C");
    finish();
  });

  it("keeps a stopped drawer isolated until revalidation supplies its own context", async () => {
    const finish = await hydrateDrawer();
    await answer("/strict/b", { status: 403 });
    answers.clear();
    const done = outside.router?.revalidate("/strict/b");
    await settle();
    expect(text("drawer")).toBe("denied 403");
    expect(drawerContext()).toEqual({});
    expect(requests).toEqual(["/strict/b", "/strict/b"]);
    await answer("/strict/b", { tenant: "B" });
    await done;
    expect(text("drawer")).toBe("Bb B");
    finish();
  });

  it("loads the context of a path the app seeded, once the view's render is over", async () => {
    const finish = await hydrateDrawer();
    outside.router?.cache.seed("/strict/c", { "$layout[1].site": 1 });
    late.open?.("/strict/c");
    flush();
    expect(text("late")).toBe("waiting");
    await settle();
    expect(requests).toEqual(["/strict/b", "/strict/c"]);
    await answer("/strict/c", { tenant: "C" });
    expect(text("late")).toBe("Cc C");
    finish();
  });

  it("asks nothing for a seeded path whose view is gone or moved on by then", async () => {
    const finish = await hydrateDrawer();
    outside.router?.cache.seed("/strict/c", { "$layout[1].site": 1 });
    late.open?.("/strict/c");
    flush();
    late.open?.("");
    flush();
    await settle();
    expect(text("late")).toBe("");
    // The drawer goes to the seeded path and on to another in one go.
    void outside.router?.view("drawer")?.history.replace("/strict/c");
    void outside.router?.view("drawer")?.history.replace("/strict/d");
    await settle();
    expect(requests).toEqual(["/strict/b", "/strict/d"]);
    await answer("/strict/d", { tenant: "D" });
    expect(text("drawer")).toBe("Dd D");
    finish();
  });

  it("keeps waiting when the app seeds the path's data", async () => {
    const finish = await hydrateDrawer();
    outside.router?.cache.seed("/strict/b", { "$layout[1].site": 2 });
    await settle();
    expect(text("drawer")).toBe("waiting");
    await answer("/strict/b", { tenant: "B" });
    expect(text("drawer")).toBe("Bb B");
    expect(requests).toEqual(["/strict/b"]);
    finish();
  });
});
