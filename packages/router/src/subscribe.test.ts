// @vitest-environment jsdom
// A capability's `subscribe` hook in the browser: hydrating the pages
// subscribe.ssr.test.tsx rendered, then who subscribes and who cleans up.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createMemo, createSignal, flush, onCleanup, untrack } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { routes } from "./fixtures/subscribe-app.js";
import { clearClientCapabilities, defineClientCapability, type DataRead, type DataStatus } from "./index.js";
import { useRouter, type Router } from "./router.js";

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

const element = (name: string): Element | null => document.querySelector(`p.${name}`);
const text = (name: string): string | undefined => element(name)?.textContent;

const log: string[] = [];
/** Moves the newest subscription on to a value. */
let push: (value: string) => void = () => {};

function subscribeWith(status: DataStatus, value?: string): void {
  defineClientCapability("live.get", {
    subscribe(input): DataRead<string> {
      const { id } = input;
      const [state, setState] = createSignal({ status, value });
      push = (next) => {
        setState({ status: "success", value: next });
      };
      log.push(`subscribe ${id}`);
      onCleanup(() => log.push(`dispose ${id}`));
      const data = createMemo(() => state().value);
      return { data, status: () => state().status, error: () => undefined, retry: () => log.push(`retry ${id}`) };
    },
  });
}

/** Answers `/_data` with values named after the path. */
const fetchData = vi.fn<(url: string) => Promise<Response>>(async (url) => {
  const path = new URL(url, "http://x").searchParams.get("path") ?? "";
  const frames = [
    ...["live", "plain"].map((key) => ({ type: "data", key, ok: true, data: `loaded ${key} ${path}` })),
    { type: "done" },
  ];
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
});

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
let dispose: (() => void) | undefined;

beforeEach(() => {
  log.length = 0;
  fetchData.mockClear();
  vi.stubGlobal("fetch", fetchData);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  flush();
  clearClientCapabilities();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
});

/** Hydrates the server's page at `path`. `hydrateApp` follows the browser's history. */
async function hydrate(file: string, path: string): Promise<void> {
  window.history.replaceState(null, "", path);
  serverPage(file);
  dispose = await hydrateApp({ routes });
}

async function go(path: string): Promise<void> {
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
  await settle();
}

describe("subscribe on a hydrated page", () => {
  it("adopts the server's nodes, then shows the value subscribe already had", async () => {
    subscribeWith("success", "pushed");
    window.history.replaceState(null, "", "/live/a");
    serverPage("subscribe.html");
    const live = element("live");
    const plain = element("plain");
    expect(live?.textContent).toBe("server live success");
    dispose = await hydrateApp({ routes });
    await settle();
    expect(element("live")).toBe(live);
    expect(element("plain")).toBe(plain);
    expect(text("live")).toBe("pushed success");
    expect(text("plain")).toBe("server plain success");
    expect(document.title).toBe("pushed");
    expect(log).toEqual(["subscribe a"]);
    expect(fetchData).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("keeps the server's value until a pending subscription answers", async () => {
    subscribeWith("pending");
    await hydrate("subscribe.html", "/live/a");
    await settle();
    expect(text("live")).toBe("server live success");
    push("first");
    await settle();
    expect(text("live")).toBe("first success");
    push("second");
    await settle();
    expect(text("live")).toBe("second success");
    expect(log).toEqual(["subscribe a"]);
  });

  it("hydrates a streamed fragment with the values the server sent in it", async () => {
    subscribeWith("success", "pushed");
    window.history.replaceState(null, "", "/late/a");
    serverPage("subscribe-late.html");
    const live = element("live");
    const plain = element("plain");
    expect(live?.textContent).toBe("server live");
    dispose = await hydrateApp({ routes });
    await settle();
    expect(element("live")).toBe(live);
    expect(element("plain")).toBe(plain);
    expect(text("live")).toBe("pushed");
    expect(text("plain")).toBe("server plain");
    expect(log).toEqual(["subscribe a"]);
    expect(fetchData).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  // Hydration keeps the server's text, so only the values show a key that took another one's.
  it.each<DataStatus>(["pending", "success"])("reads each key's own streamed value beside a %s subscription", async (status) => {
    subscribeWith(status, status === "success" ? "pushed" : undefined);
    let values: (() => readonly unknown[]) | undefined;
    const table = routes.map((route) => {
      const page = route.page;
      if (route.id !== "/late/[id]" || typeof page === "function") return route;
      const Page = (props: Parameters<typeof page.default>[0]) => {
        const own: { readonly data: Readonly<Record<"live" | "plain", DataRead<string>>> } = props;
        values = () => untrack(() => [own.data.live.data(), own.data.plain.data()]);
        return page.default(props);
      };
      return { ...route, page: { ...page, default: Page } };
    });
    window.history.replaceState(null, "", "/late/a");
    serverPage("subscribe-late.html");
    dispose = await hydrateApp({ routes: table });
    await settle();
    const live = status === "success" ? "pushed" : "server live";
    expect(values?.()).toEqual([live, "server plain"]);
    await go("/late/a?filter=x");
    expect(values?.()).toEqual([live, "server plain"]);
    push("next");
    await settle();
    expect(values?.()).toEqual(["next", "server plain"]);
    expect(log).toEqual(["subscribe a"]);
    expect(fetchData).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("disposes the hydrated subscription when the page leaves", async () => {
    subscribeWith("success", "pushed");
    await hydrate("subscribe.html", "/live/a");
    await settle();
    await go("/live/b");
    expect(text("live")).toBe("pushed success");
    expect(text("plain")).toBe("loaded plain /live/b success");
    expect(log).toHaveLength(3);
    expect(new Set(log)).toEqual(new Set(["dispose a", "subscribe a", "subscribe b"]));
    await go("/");
    expect(text("home")).toBe("home");
    expect(log).toHaveLength(4);
    expect(new Set(log)).toEqual(new Set(["dispose a", "dispose b", "subscribe a", "subscribe b"]));
  });

  it.each<DataStatus>(["pending", "success"])("keeps a %s subscription through a search change and a revalidation", async (status) => {
    subscribeWith(status, status === "success" ? "live" : undefined);
    let router: Router | undefined;
    const table = routes.map((route) => {
      const page = route.page;
      if (route.id !== "/live/[id]" || typeof page === "function") return route;
      const Page = (props: Parameters<typeof page.default>[0]) => {
        router = useRouter();
        return page.default(props);
      };
      return { ...route, page: { ...page, default: Page } };
    });
    window.history.replaceState(null, "", "/live/a");
    serverPage("subscribe.html");
    dispose = await hydrateApp({ routes: table });
    await settle();
    await go("/live/a?filter=x");
    expect(text("live")).toBe(status === "success" ? "live success" : "server live success");
    expect(fetchData).not.toHaveBeenCalled();
    await router?.revalidate();
    await settle();
    // Until the subscription answers, the page shows the loader's newest value.
    expect(text("live")).toBe(status === "success" ? "live success" : "loaded live /live/a success");
    expect(text("plain")).toBe("loaded plain /live/a success");
    push("pushed");
    await settle();
    expect(text("live")).toBe("pushed success");
    expect(log).toEqual(["subscribe a"]);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(error).not.toHaveBeenCalled();
  });

  it("disposes the subscription with the app", async () => {
    subscribeWith("pending");
    await hydrate("subscribe.html", "/live/a");
    await settle();
    dispose?.();
    dispose = undefined;
    flush();
    expect(log).toEqual(["subscribe a", "dispose a"]);
  });
});
