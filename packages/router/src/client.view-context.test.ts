// @vitest-environment jsdom
// Hydrates the page view-context.ssr.test.tsx rendered at /teams/a?p=/orgs/b,
// where the page is tenant A's, the drawer B's and the side view nobody's.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { handles, routes } from "./fixtures/view-context-app.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function serverPage(edit: (html: string) => string = (html) => html): void {
  const html = edit(readFileSync(join(import.meta.dirname, "fixtures/view-context.html"), "utf8"));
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

const fetched = vi.fn<(url: string) => Promise<Response>>(async (url) => {
  const path = new URL(url, "http://x").searchParams.get("path") ?? "";
  const frames = [
    { type: "match", buildId: "b1", route: path, params: {} },
    { type: "context", context: { tenant: { name: "C" } } },
    { type: "done" },
  ];
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
});

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState(null, "", "/teams/a?p=/orgs/b");
  fetched.mockClear();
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
});
