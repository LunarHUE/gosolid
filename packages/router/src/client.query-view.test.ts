// @vitest-environment jsdom
// Hydrates the page query-view.ssr.test.tsx rendered at /?p=/detail with
// route modules that take a while to import, as on a cold load.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearClientCapabilities, defineClientCapability } from "./capabilities.js";
import { hydrateApp } from "./client.js";
import { routes } from "./fixtures/query-view-app.js";
import type { DataRead } from "./index.js";
import type { ClientRoute, RouteModule } from "./router.js";

const DELAY = 60;

async function settle(): Promise<void> {
  // Longer than an import, so a view that hydrated without its module renders again.
  await new Promise((resolve) => setTimeout(resolve, DELAY * 2));
  flush();
}

function serverPage(): void {
  const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures/query-view.html"), "utf8"), "text/html");
  document.body.replaceChildren(...parsed.body.children);
  for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
    // The fixture is the router's own server output.
    // oxlint-disable-next-line typescript/no-implied-eval
    new Function(script.textContent)();
  }
}

function input(): HTMLInputElement {
  const found = document.querySelector<HTMLInputElement>("#name");
  if (found === null) throw new Error("no #name on the page");
  return found;
}

/** The app's routes with each page behind an import of DELAY ms, and the ids imported so far. */
function lazyRoutes(load: (id: string, page: RouteModule) => RouteModule = (_id, page) => page) {
  const imported: string[] = [];
  const table = routes.map((route): ClientRoute => {
    const { page } = route;
    if (typeof page === "function") throw new Error("the fixture's pages are modules");
    return {
      ...route,
      page: async () => {
        imported.push(route.id);
        await new Promise((resolve) => setTimeout(resolve, DELAY));
        return load(route.id, page);
      },
    };
  });
  return { table, imported };
}

/** The app's routes, where the first `failures` imports of the drawer's page fail. */
function failing(failures: number): readonly ClientRoute[] {
  let tries = 0;
  return lazyRoutes((id, page) => {
    if (id === "/detail" && (tries += 1) <= failures) throw new Error("chunk failed");
    return page;
  }).table;
}

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  window.history.replaceState(null, "", "/?p=/detail");
  vi.stubGlobal("fetch", vi.fn<(url: string) => Promise<Response>>(() => Promise.reject(new Error("offline"))));
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  serverPage();
});

afterEach(() => {
  clearClientCapabilities();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

describe("hydrateApp with secondary views", () => {
  it("keeps the nodes, focus and draft of a view whose route is lazy", async () => {
    const read: DataRead<{ readonly name: string }> = { data: () => ({ name: "one" }), status: () => "success", error: () => undefined, retry: () => {} };
    const seed = vi.fn<(input: unknown, value: unknown) => void>();
    const subscribe = vi.fn<(input: unknown) => typeof read>(() => read);
    defineClientCapability("item.get", { hydrate: seed, subscribe });
    const { table, imported } = lazyRoutes();
    const original = input();
    const section = document.querySelector("section");
    const side = document.querySelector("p.side");
    expect(side).not.toBeNull();
    original.focus();
    original.value = "draft";

    const dispose = await hydrateApp({ routes: table });
    await settle();

    expect(input()).toBe(original);
    expect(document.activeElement).toBe(original);
    expect(original.value).toBe("draft");
    expect(document.querySelector("section")).toBe(section);
    expect(document.querySelectorAll("section")).toHaveLength(1);
    // The URL doesn't name this view's path at all.
    expect(document.querySelector("p.side")).toBe(side);
    expect(warn).not.toHaveBeenCalled();

    const button = document.querySelector<HTMLButtonElement>("#count");
    button?.click();
    flush();
    expect(button?.isConnected).toBe(true);
    expect(button?.textContent).toBe("one 1");

    expect(seed).toHaveBeenCalledExactlyOnceWith({ id: "i1" }, { name: "one" });
    expect(subscribe).toHaveBeenCalledExactlyOnceWith({ id: "i1" });
    expect(fetch).not.toHaveBeenCalled();
    // Each rendered route is imported once, and no other route is.
    expect(imported).toEqual(["/", "/detail", "/side"]);
    dispose();
  });

  it("renders the history state the server never got, in the nodes it sent", async () => {
    window.history.replaceState({ __idx: 2, usr: { from: "list" } }, "", "/?p=/detail");
    const state = document.querySelector("#state");
    expect(state?.textContent).toBe("null");
    const dispose = await hydrateApp({ routes: lazyRoutes().table });
    await settle();
    expect(document.querySelector("#state")).toBe(state);
    expect(state?.textContent).toBe('{"from":"list"}');
    expect(warn).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    dispose();
  });

  it("still hydrates the page when a secondary view's import fails", async () => {
    let failed = false;
    const { table } = lazyRoutes((id, page) => {
      if (id === "/detail" && !failed) {
        failed = true;
        throw new Error("chunk failed");
      }
      return page;
    });
    const home = document.querySelector("p.home");
    const dispose = await hydrateApp({ routes: table });
    await settle();
    expect(document.querySelector("p.home")).toBe(home);
    // The view imports the module again and renders.
    expect(document.querySelector("#count")?.textContent).toBe("one 0");
    dispose();
  });

  it("hydrates the server's nodes of a view whose import fails once", async () => {
    const section = document.querySelector("section");
    const dispose = await hydrateApp({ routes: failing(1) });
    await settle();
    expect(document.querySelectorAll("section")).toHaveLength(1);
    expect(document.querySelector("section")).toBe(section);
    expect(fetch).not.toHaveBeenCalled();
    dispose();
  });

  it("replaces the server's nodes of a view whose import still fails as the page hydrates", async () => {
    const side = document.querySelector("p.side");
    const dispose = await hydrateApp({ routes: failing(2) });
    flush();
    // On screen, without its modules yet.
    expect(document.querySelectorAll("section")).toHaveLength(1);
    await settle();
    expect(document.querySelectorAll("section")).toHaveLength(1);
    document.querySelector<HTMLButtonElement>("#count")?.click();
    flush();
    expect(document.querySelector("#count")?.textContent).toBe("one 1");
    expect(document.querySelector("p.side")).toBe(side);
    expect(fetch).not.toHaveBeenCalled();

    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(document.querySelector("section")).toBeNull();
    expect(document.querySelector("p.side")).toBe(side);
    dispose();
  });

  it("takes the server's nodes away with a view whose import never worked", async () => {
    const unhandled = vi.fn<(error: unknown) => void>();
    process.on("unhandledRejection", unhandled);
    const home = document.querySelector("p.home");
    const dispose = await hydrateApp({ routes: failing(Infinity) });
    await settle();
    expect(document.querySelectorAll("section")).toHaveLength(1);
    expect(document.querySelector("p.home")).toBe(home);

    window.history.replaceState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await settle();
    expect(document.querySelector("section")).toBeNull();
    expect(document.querySelector("p.side")).not.toBeNull();
    expect(unhandled).toHaveBeenCalledOnce();
    process.off("unhandledRejection", unhandled);
    dispose();
  });

  it("takes them away when the page's query changes under the open view", async () => {
    const dispose = await hydrateApp({ routes: failing(3) });
    flush();
    window.history.replaceState(null, "", "/?p=/detail&tenant=b");
    window.dispatchEvent(new PopStateEvent("popstate"));
    flush();
    expect(document.querySelector("section")).toBeNull();
    dispose();
  });
});
