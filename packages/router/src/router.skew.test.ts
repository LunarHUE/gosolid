// @vitest-environment jsdom
// Navigations the server answers from another build than the page's.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hardNavigate } from "./data-client.js";
import { call, defineRoute, query } from "./index.js";
import { createMemoryHistory, createQueryViewHistory, createSharedDataCache, RouterProvider, RouterView, type ClientRoute, type RouteModule } from "./router.js";

const text = (children: string): JSX.Element => createComponent(Dynamic<"p">, { component: "p", children });

/** An answer to `/_data` from `build`. */
const from = (build: string): Response =>
  new Response(['{"type":"data","key":"item","ok":true,"data":1}', '{"type":"done"}', ""].join("\n"), {
    headers: { "content-type": "application/x-ndjson", "x-build-id": build },
  });

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

const itemPage: RouteModule = { default: () => text("item"), route: defineRoute({ data: { item: call("machine.get", { id: query("filter") }) } }) };

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.unstubAllGlobals();
});

interface Gate<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

const ignore = (): void => {};

function gate<T>(): Gate<T> {
  let resolve: Gate<T>["resolve"] = ignore;
  let reject: Gate<T>["reject"] = ignore;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

/** An app on build a, at `/`, whose `/_data` requests for `/items` wait in `asked`. */
async function mount(chunk: () => Promise<RouteModule>, drawer = false) {
  const asked: (Gate<Response> & { readonly path: string })[] = [];
  const fetch = async (url: string): Promise<Response> => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    if (!path.startsWith("/items")) return from("a");
    const answer = { ...gate<Response>(), path };
    asked.push(answer);
    return answer.promise;
  };
  const onVersionSkew = vi.fn<(target: string, build?: string) => void>();
  const cache = createSharedDataCache({ buildId: "a", fetch, onVersionSkew });
  const history = createMemoryHistory(["/"]);
  const routes: readonly ClientRoute[] = [
    { id: "/", path: "/{$}", page: { default: () => text("home") } },
    { id: "/about", path: "/about", page: { default: () => text("about") } },
    { id: "/items", path: "/items", page: chunk },
  ];
  const rejected: unknown[] = [];
  const record = (reason: unknown): void => void rejected.push(reason);
  process.on("unhandledRejection", record);
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        history,
        get children() {
          return [createComponent(RouterView, {}), drawer ? createComponent(RouterView, { name: "drawer", history: createQueryViewHistory(history, "p") }) : undefined];
        },
      }),
    container,
  );
  cleanups.push(dispose, () => process.off("unhandledRejection", record));
  await settle();
  return { asked, cache, container, history, onVersionSkew, rejected };
}

const loaded = (): Promise<RouteModule> => Promise.resolve(itemPage);
const missing = (): Promise<RouteModule> => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

describe("where a page load for a new build goes", () => {
  it("is the page's whole URL, whether the chunk is loaded or not", async () => {
    const app = await mount(loaded);
    for (const target of ["/items?view=compact&filter=open#details", "/items?view=full&filter=done#top"]) {
      void app.history.push(target);
      await settle();
      app.asked.at(-1)?.resolve(from("b"));
      await settle();
      expect(app.onVersionSkew).toHaveBeenLastCalledWith(target, "b");
    }
    // The chunk is in for the second, so its data path lacks the page's own param.
    expect(app.asked.map(({ path }) => path)).toEqual(["/items?view=compact&filter=open", "/items?filter=done"]);
  });

  it("is the page's URL when a drawer finds out", async () => {
    const app = await mount(loaded, true);
    void app.history.push("/about?p=/items#here");
    await settle();
    app.asked[0]?.resolve(from("b"));
    await settle();
    expect(app.onVersionSkew.mock.calls).toEqual([["/about?p=/items#here", "b"]]);
  });

  it("follows a client-only query change made while the load runs", async () => {
    const app = await mount(loaded);
    void app.history.push("/items?view=a");
    await settle();
    void app.history.push("/items?view=b#end");
    await settle();
    for (const { resolve } of app.asked) resolve(from("b"));
    await settle();
    expect(app.onVersionSkew).toHaveBeenCalledWith("/items?view=b#end", "b");
    expect(app.onVersionSkew.mock.calls.every(([target]) => target === "/items?view=b#end")).toBe(true);
  });
});

describe("a chunk that fails to load", () => {
  it("loads the page in full when the headers of another build come later", async () => {
    const app = await mount(missing);
    void app.history.push("/items?view=a#b");
    await settle();
    expect(app.onVersionSkew).not.toHaveBeenCalled();
    for (const { resolve } of app.asked) resolve(from("b"));
    await settle();
    expect(app.onVersionSkew.mock.calls).toEqual([["/items?view=a#b", "b"]]);
    expect(app.rejected).toEqual([]);
  });

  it("asks nothing more once the data told of the other build", async () => {
    const chunk = gate<RouteModule>();
    const app = await mount(async () => chunk.promise);
    void app.history.push("/items");
    await settle();
    app.asked[0]?.resolve(from("b"));
    await settle();
    chunk.reject(new TypeError("gone"));
    await settle();
    expect(app.asked).toHaveLength(1);
    expect(app.onVersionSkew).toHaveBeenCalledTimes(1);
    expect(app.rejected).toEqual([]);
  });

  it("is an error when the server runs the same build, or doesn't answer", async () => {
    const app = await mount(missing);
    void app.history.push("/items");
    await settle();
    app.asked.at(-1)?.resolve(from("a"));
    await settle();
    void app.history.push("/items?filter=x");
    await settle();
    app.asked.at(-1)?.reject(new TypeError("offline"));
    await settle();
    expect(app.rejected).toEqual([new TypeError("Failed to fetch dynamically imported module"), new TypeError("Failed to fetch dynamically imported module")]);
    expect(app.onVersionSkew).not.toHaveBeenCalled();
    // One request with the navigation and one after the failure.
    expect(app.asked).toHaveLength(4);
  });

  it("takes the answer of a load that replaces the one it asked for", async () => {
    for (const build of ["a", "b"]) {
      const app = await mount(missing);
      void app.history.push("/items");
      await settle();
      app.cache.refresh();
      await settle();
      expect(app.asked).toHaveLength(3);
      // The two replaced requests end first, as aborted ones do.
      for (const { resolve } of app.asked.slice(0, 2)) resolve(from(build));
      await settle();
      expect(app.rejected).toEqual([]);
      app.asked.at(-1)?.resolve(from(build));
      await settle();
      expect(app.onVersionSkew).toHaveBeenCalledTimes(build === "b" ? 1 : 0);
      expect(app.rejected).toHaveLength(build === "b" ? 0 : 1);
      for (const cleanup of cleanups.splice(0)) cleanup();
    }
  });

  it("does nothing once the user went elsewhere", async () => {
    const app = await mount(missing);
    void app.history.push("/items");
    await settle();
    void app.history.push("/about");
    await settle();
    for (const { resolve } of app.asked) resolve(from("b"));
    await settle();
    expect(app.container.textContent).toBe("about");
    expect(app.onVersionSkew).not.toHaveBeenCalled();
    expect(app.rejected).toEqual([]);
  });

  it("doesn't ask again when it fails after the user went elsewhere", async () => {
    const chunk = gate<RouteModule>();
    const app = await mount(async () => chunk.promise);
    void app.history.push("/items");
    await settle();
    void app.history.push("/about");
    await settle();
    chunk.reject(new TypeError("gone"));
    await settle();
    expect(app.asked).toHaveLength(1);
    expect(app.container.textContent).toBe("about");
    expect(app.rejected).toEqual([]);
  });
});

describe("hardNavigate", () => {
  it.each([
    ["/items?a=1#b", "reload"],
    ["/items?a=1", "reload"],
    ["/items?a=2#b", "assign"],
    ["/other", "assign"],
  ] as const)("from /items?a=1#b to %s calls %s", (target, method) => {
    const location = { href: "http://x/items?a=1#b", assign: vi.fn<(url: string) => void>(), reload: vi.fn<() => void>() };
    vi.stubGlobal("location", location);
    hardNavigate(target);
    expect(location.reload).toHaveBeenCalledTimes(method === "reload" ? 1 : 0);
    expect(location.assign.mock.calls).toEqual(method === "assign" ? [[target]] : []);
  });
});
