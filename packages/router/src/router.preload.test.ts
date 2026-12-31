// @vitest-environment jsdom
// Link preload modes, usePreload(), and preloads the middleware turns away.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, createSignal, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cap, clearClientCapabilities, defineClientCapability, defineRoute, param, query, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  Link,
  RouterProvider,
  RouterView,
  usePreload,
  type ClientRoute,
  type LinkProps,
  type Preload,
  type PreloadMode,
  type RouteModule,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

function ndjson(lines: readonly unknown[]): Response {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

/** Answers `/machines/<id>` with data, or as middleware would while `gate` says so. */
function fakeFetch() {
  const paths: string[] = [];
  const state = { gate: "open" as "open" | "signed-out" | "forbidden" };
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    paths.push(path);
    if (!path.startsWith("/machines/")) return Promise.resolve(ndjson([{ type: "done" }]));
    if (state.gate === "signed-out") return Promise.resolve(ndjson([{ type: "redirect", location: "/login" }]));
    if (state.gate === "forbidden") return Promise.resolve(ndjson([{ type: "status", status: 403 }]));
    const id = path.split("/").pop() ?? "";
    return Promise.resolve(ndjson([{ type: "data", key: "summary", ok: true, data: { id, hostname: `${id}.lab` } }, { type: "done" }]));
  });
  return { fetch, paths, state };
}

function MachinePage(props: { readonly data: { readonly summary: DataRead<{ readonly hostname: string }> } }): JSX.Element {
  return el("p", {
    class: "machine",
    get children() {
      return props.data.summary.data()?.hostname ?? "loading";
    },
  });
}

const machinePage: RouteModule = { default: MachinePage, route: defineRoute({ data: { summary: cap("machine.get", { id: param("id") }) } }) };
const blank: RouteModule = { default: () => el("p", { children: "blank" }) };

const captured: { preload?: Preload | undefined } = {};

function Probe(): JSX.Element {
  captured.preload = usePreload();
  return null;
}

type MachineLink = Omit<LinkProps<"/machines/[id]">, "to" | "params">;

interface MountOptions {
  readonly links?: readonly (MachineLink & { readonly id: string; readonly machine?: string })[];
  readonly defaultPreload?: PreloadMode;
  readonly defaultPreloadDelay?: number;
}

function mount(options: MountOptions = {}) {
  const { fetch, paths, state } = fakeFetch();
  // A new loader per mount, so the router's module memo starts empty.
  const chunk = vi.fn<() => Promise<RouteModule>>(() => Promise.resolve(machinePage));
  const routes: readonly ClientRoute[] = [
    { id: "/", path: "/{$}", page: blank },
    { id: "/login", path: "/login", page: blank },
    { id: "/machines/[id]", path: "/machines/{id}", page: chunk },
  ];
  const onStatus = vi.fn<(status: number, path: string) => void>();
  const onRedirect = vi.fn<(location: string) => void>();
  const cacheStatus = vi.fn<(status: number) => void>();
  const onVersionSkew = vi.fn<(path: string) => void>();
  const cache = createSharedDataCache({ fetch, onRedirect, onStatus: cacheStatus, onVersionSkew });
  const page = createMemoryHistory(["/"]);
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        onStatus,
        defaultPreload: options.defaultPreload,
        defaultPreloadDelay: options.defaultPreloadDelay,
        get children() {
          return [
            createComponent(Probe, {}),
            createComponent(RouterView, { history: page }),
            ...(options.links ?? []).map(({ machine = "m1", ...link }) =>
              createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: machine }, children: link.id, ...link }),
            ),
          ];
        },
      }),
    container,
  );
  const anchor = (id: string): HTMLAnchorElement => {
    const found = container.querySelector(`#${id}`);
    if (!(found instanceof HTMLAnchorElement)) throw new Error(`no link #${id}`);
    return found;
  };
  return {
    anchor,
    chunk,
    container,
    fetch,
    page,
    paths,
    state,
    onStatus,
    onRedirect,
    cacheStatus,
    onVersionSkew,
    /** The `/_data` requests past the first page's. */
    preloads: (): string[] => paths.filter((path) => path !== "/"),
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
  await settle();
}

/** An IntersectionObserver the test makes report visibility. */
function gate<T>() {
  const slot: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => (slot.resolve = resolve));
  return { promise, resolve: (value: T) => slot.resolve?.(value) };
}

class FakeObserver {
  static readonly made: FakeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;

  constructor(private readonly callback: (entries: readonly { readonly isIntersecting: boolean; readonly target: Element }[]) => void) {
    FakeObserver.made.push(this);
  }

  observe(target: Element): void {
    this.observed.push(target);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  report(isIntersecting: boolean): void {
    this.callback(this.observed.map((target) => ({ isIntersecting, target })));
  }
}

afterEach(() => {
  captured.preload = undefined;
  vi.useRealTimers();
  FakeObserver.made.length = 0;
  vi.unstubAllGlobals();
  clearClientCapabilities();
});

describe("preload=intent", () => {
  it("fires nothing when the pointer leaves before the delay", async () => {
    const app = mount({ links: [{ id: "m1" }] });
    await settle();
    vi.useFakeTimers();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await vi.advanceTimersByTimeAsync(20);
    app.anchor("m1").dispatchEvent(new Event("pointerleave"));
    await vi.advanceTimersByTimeAsync(80);
    vi.useRealTimers();
    expect(app.preloads()).toEqual([]);
    expect(app.chunk).not.toHaveBeenCalled();
    app.dispose();
  });

  it("loads chunks and data once the pointer stays past the delay", async () => {
    const app = mount({ links: [{ id: "m1" }] });
    await settle();
    vi.useFakeTimers();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await vi.advanceTimersByTimeAsync(20);
    expect(app.preloads()).toEqual([]);
    await vi.advanceTimersByTimeAsync(60);
    vi.useRealTimers();
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1"]);
    expect(app.chunk).toHaveBeenCalledTimes(1);

    // The click renders from the preloaded copy.
    app.anchor("m1").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(app.container.querySelector("p.machine")?.textContent).toBe("m1.lab");
    expect(app.preloads()).toEqual(["/machines/m1"]);
    app.dispose();
  });

  it("cancels a focus preload on blur and preloads on a focus that stays", async () => {
    const app = mount({ links: [{ id: "m1" }] });
    await settle();
    app.anchor("m1").dispatchEvent(new FocusEvent("focus"));
    app.anchor("m1").dispatchEvent(new FocusEvent("blur"));
    await sleep(80);
    expect(app.preloads()).toEqual([]);
    app.anchor("m1").dispatchEvent(new FocusEvent("focus"));
    await sleep(80);
    expect(app.preloads()).toEqual(["/machines/m1"]);
    app.dispose();
  });

  it("drops a pending preload when the link unmounts", async () => {
    const app = mount({ links: [{ id: "m1" }] });
    await settle();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    app.dispose();
    await sleep(80);
    expect(app.preloads()).toEqual([]);
  });

  it("takes preloadDelay from the link, then from the provider", async () => {
    const app = mount({ links: [{ id: "now", preloadDelay: 0 }, { id: "slow", machine: "m2" }], defaultPreloadDelay: 150 });
    await settle();
    vi.useFakeTimers();
    app.anchor("now").dispatchEvent(new Event("pointerenter"));
    app.anchor("slow").dispatchEvent(new Event("pointerenter"));
    await vi.advanceTimersByTimeAsync(0);
    expect(app.preloads()).toEqual(["/machines/m1"]);
    await vi.advanceTimersByTimeAsync(80);
    expect(app.preloads()).toEqual(["/machines/m1"]);
    await vi.advanceTimersByTimeAsync(100);
    vi.useRealTimers();
    expect(app.preloads()).toEqual(["/machines/m1", "/machines/m2"]);
    app.dispose();
  });
});

/** A viewport link to `/machines/<id>`, where `go` sets the id. */
async function retargeted() {
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  const [id, setId] = createSignal("m1");
  const { fetch, paths } = fakeFetch();
  const chunk = gate<RouteModule>();
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes: [{ id: "/machines/[id]", path: "/machines/{id}", page: () => chunk.promise }],
        cache: createSharedDataCache({ fetch }),
        get children() {
          return createComponent(Link<"/machines/[id]">, {
            to: "/machines/[id]",
            preload: "viewport",
            get params() {
              return { id: id() };
            },
          });
        },
      }),
    container,
  );
  await settle();
  return {
    paths,
    chunk,
    dispose,
    go: async (next: string) => {
      setId(next);
      await settle();
    },
    /** Reports the link's place to the observer that watches it, if any. */
    report: async (visible: boolean) => {
      const observer = FakeObserver.made.at(-1);
      if (observer?.disconnected === false) observer.report(visible);
      await settle();
    },
  };
}

describe("preload=viewport", () => {
  it("preloads once the link is visible and disconnects", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const app = mount({ links: [{ id: "m1", preload: "viewport" }] });
    await settle();
    expect(FakeObserver.made).toHaveLength(1);
    const [observer] = FakeObserver.made;
    expect(observer?.observed).toEqual([app.anchor("m1")]);
    expect(app.preloads()).toEqual([]);

    observer?.report(false);
    await settle();
    expect(app.preloads()).toEqual([]);

    observer?.report(true);
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1"]);
    expect(app.chunk).toHaveBeenCalledTimes(1);
    expect(observer?.disconnected).toBe(true);

    // Hover doesn't preload a viewport link again.
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await sleep(80);
    expect(app.preloads()).toEqual(["/machines/m1"]);
    app.dispose();
  });

  describe("when the target changes on a mounted link", () => {
    it("preloads the new target once the link is in view, and each target once", async () => {
      const app = await retargeted();
      app.chunk.resolve(machinePage);
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m1"]);

      await app.go("m2");
      await app.report(false);
      expect(app.paths).toEqual(["/machines/m1"]);
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m1", "/machines/m2"]);

      await app.go("m1");
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m1", "/machines/m2"]);
      app.dispose();
      expect(FakeObserver.made.every(({ disconnected }) => disconnected)).toBe(true);
    });

    it("preloads the new target while the one before still loads", async () => {
      const app = await retargeted();
      await app.report(true);
      await app.go("m2");
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m1", "/machines/m2"]);
      app.dispose();
    });

    it("stops watching for a target it no longer has", async () => {
      const app = await retargeted();
      await app.go("m2");
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m2"]);
      await app.go("m3");
      await app.go("m2");
      await app.report(true);
      expect(app.paths).toEqual(["/machines/m2"]);
      app.dispose();
    });
  });

  it("disconnects when the link unmounts before it shows", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const app = mount({ links: [{ id: "m1", preload: "viewport" }] });
    await settle();
    app.dispose();
    expect(FakeObserver.made[0]?.disconnected).toBe(true);
  });

  it("does nothing without IntersectionObserver", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const app = mount({ links: [{ id: "m1", preload: "viewport" }] });
    await sleep(80);
    expect(app.anchor("m1").getAttribute("href")).toBe("/machines/m1");
    expect(app.preloads()).toEqual([]);
    app.dispose();
  });

  it("still calls the link's own ref", async () => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
    const ref = vi.fn<(anchor: HTMLAnchorElement) => void>();
    const app = mount({ links: [{ id: "m1", preload: "viewport", ref }] });
    await settle();
    expect(ref).toHaveBeenCalledWith(app.anchor("m1"));
    app.dispose();
  });
});

describe("preload=chunks", () => {
  it("loads the route's chunks and makes no /_data request", async () => {
    const app = mount({ links: [{ id: "m1", preload: "chunks", preloadDelay: 0 }] });
    await settle();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await settle();
    expect(app.chunk).toHaveBeenCalledTimes(1);
    expect(app.preloads()).toEqual([]);

    // The data loads with the navigation.
    app.anchor("m1").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1"]);
    expect(app.chunk).toHaveBeenCalledTimes(1);
    app.dispose();
  });
});

describe("preload={false} and defaultPreload", () => {
  it("never preloads a link with preload={false}", async () => {
    const app = mount({ links: [{ id: "m1", preload: false, preloadDelay: 0 }] });
    await settle();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    app.anchor("m1").dispatchEvent(new FocusEvent("focus"));
    await sleep(80);
    expect(app.preloads()).toEqual([]);
    expect(app.chunk).not.toHaveBeenCalled();
    app.dispose();
  });

  it("follows defaultPreload unless the link says otherwise", async () => {
    const app = mount({ links: [{ id: "off" }, { id: "on", machine: "m2", preload: "intent" }], defaultPreload: false, defaultPreloadDelay: 0 });
    await settle();
    app.anchor("off").dispatchEvent(new Event("pointerenter"));
    app.anchor("on").dispatchEvent(new Event("pointerenter"));
    await settle();
    expect(app.preloads()).toEqual(["/machines/m2"]);
    app.dispose();
  });

  it("applies a defaultPreload of chunks to links without preload", async () => {
    const app = mount({ links: [{ id: "m1" }], defaultPreload: "chunks", defaultPreloadDelay: 0 });
    await settle();
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await settle();
    expect(app.chunk).toHaveBeenCalledTimes(1);
    expect(app.preloads()).toEqual([]);
    app.dispose();
  });
});

describe("usePreload", () => {
  it("builds the path from the route and params and warms the shared cache", async () => {
    const hydrate = vi.fn<(input: { readonly id: string }, payload: unknown) => void>();
    defineClientCapability("machine.get", { hydrate });
    const app = mount();
    await settle();
    await captured.preload?.("/machines/[id]", { params: { id: "m2" } });
    await settle();
    expect(app.preloads()).toEqual(["/machines/m2"]);
    expect(app.chunk).toHaveBeenCalledTimes(1);
    expect(hydrate).toHaveBeenCalledWith({ id: "m2" }, { id: "m2", hostname: "m2.lab" });

    await app.page.push("/machines/m2");
    await settle();
    expect(app.container.querySelector("p.machine")?.textContent).toBe("m2.lab");
    expect(app.preloads()).toEqual(["/machines/m2"]);
    app.dispose();
  });

  it("loads only chunks with mode chunks", async () => {
    const app = mount();
    await settle();
    await captured.preload?.("/machines/[id]", { params: { id: "m1" }, mode: "chunks" });
    expect(app.chunk).toHaveBeenCalledTimes(1);
    expect(app.preloads()).toEqual([]);
    app.dispose();
  });
});

describe("preloads the middleware turns away", () => {
  it("ignores a redirect and loads afresh after sign-in", async () => {
    const app = mount();
    await settle();
    app.state.gate = "signed-out";
    await captured.preload?.("/machines/[id]", { params: { id: "m1" } });
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1"]);
    expect(app.page.location().pathname).toBe("/");
    expect(app.onRedirect).not.toHaveBeenCalled();
    expect(app.onStatus).not.toHaveBeenCalled();

    app.state.gate = "open";
    await app.page.push("/machines/m1");
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1", "/machines/m1"]);
    expect(app.page.location().pathname).toBe("/machines/m1");
    expect(app.container.querySelector("p.machine")?.textContent).toBe("m1.lab");
    app.dispose();
  });

  it("ignores a 403 on hover and still reports it on navigation", async () => {
    const app = mount({ links: [{ id: "m1", preloadDelay: 0 }] });
    await settle();
    app.state.gate = "forbidden";
    app.anchor("m1").dispatchEvent(new Event("pointerenter"));
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1"]);
    expect(app.onStatus).not.toHaveBeenCalled();
    expect(app.cacheStatus).not.toHaveBeenCalled();
    expect(app.page.location().pathname).toBe("/");

    // The turned-away copy isn't reused: the navigation asks again and reports it.
    await app.page.push("/machines/m1");
    await settle();
    expect(app.preloads()).toEqual(["/machines/m1", "/machines/m1"]);
    expect(app.onStatus).toHaveBeenCalledWith(403, "/machines/m1");
    expect(app.cacheStatus).toHaveBeenCalledWith(403);
    app.dispose();
  });

  it("follows a redirect on navigation, as before", async () => {
    const app = mount();
    await settle();
    app.state.gate = "signed-out";
    await app.page.push("/machines/m1");
    await settle();
    expect(app.page.location().pathname).toBe("/login");
    expect(app.onRedirect).toHaveBeenCalledWith("/login");
    app.dispose();
  });
});

// The route isn't one of this package's registered ones.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const preloadSearch = (search: Record<string, string>): Promise<void> => (captured.preload as unknown as (route: string, options: object) => Promise<void>)("/search", { search });

/** A chunk the test lets in, and answers to `/_data` it holds back until then if asked. */
function searchApp() {
  const requests: string[] = [];
  const answers: (() => void)[] = [];
  const state = { hold: false, gate: "open" as "open" | "signed-out" };
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    if (!path.startsWith("/search")) return Promise.resolve(ndjson([{ type: "done" }]));
    requests.push(path);
    const tenant = new URL(path, "http://x").searchParams.get("tenant");
    const answer = (): Response =>
      ndjson(
        state.gate === "open"
          ? // What middleware that reads `tenant` from the URL would make of the request.
            [{ type: "data", key: "list", ok: true, data: `answer ${requests.length}${tenant === null ? "" : ` for ${tenant}`}` }, { type: "done" }]
          : [{ type: "redirect", location: "/login" }],
      );
    if (!state.hold) return Promise.resolve(answer());
    return new Promise((resolve) => answers.push(() => resolve(answer())));
  });
  const module: RouteModule = {
    default: (props: { readonly data: { readonly list: DataRead<string> } }) =>
      el("p", {
        class: "list",
        get children() {
          return props.data.list.data() ?? "loading";
        },
      }),
    route: defineRoute({ data: { list: cap("machine.search", { q: query("q"), page: query("page"), limit: 10 }) } }),
  };
  const chunks: { readonly load: () => void; readonly fail: () => void }[] = [];
  const chunk = vi.fn<() => Promise<RouteModule>>(
    () => new Promise((resolve, reject) => chunks.push({ load: () => resolve(module), fail: () => reject(new Error("chunk gone")) })),
  );
  const routes: readonly ClientRoute[] = [
    { id: "/", path: "/{$}", page: blank },
    { id: "/search", path: "/search", page: chunk },
  ];
  const cache = createSharedDataCache({ fetch });
  const history = createMemoryHistory(["/"]);
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        get children() {
          return [createComponent(Probe, {}), createComponent(RouterView, { history })];
        },
      }),
    container,
  );
  return { answers, cache, chunk, chunks, container, dispose, history, preload: preloadSearch, requests, state, text: () => container.querySelector("p.list")?.textContent };
}

describe("preloading a route whose chunk isn't in yet", () => {
  it.each([
    ["unsorted keys", { q: "web", page: "2" }],
    ["a param no loader reads", { page: "2", q: "web", view: "compact" }],
    ["both", { view: "compact", q: "web", page: "2" }],
  ])("reuses the data for a link with %s", async (_name, search) => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload(search);
    // The chunk says which params the data reads.
    expect(app.requests).toEqual([]);
    app.chunks[0]?.load();
    await preloaded;
    await settle();
    expect(app.requests).toEqual(["/search?page=2&q=web"]);
    const to = `/search?${new URLSearchParams(search)}`;
    await app.history.push(to);
    await settle();
    expect(app.text()).toBe("answer 1");
    expect(app.requests).toHaveLength(1);
    // The params the loader skips stay in the URL.
    expect(app.history.location().search).toBe(to.slice("/search".length));
    app.dispose();
  });

  it("asks for a path without a query beside the chunk", async () => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload({});
    expect(app.requests).toEqual(["/search"]);
    app.chunks[0]?.load();
    await preloaded;
    await app.history.push("/search");
    await settle();
    expect(app.text()).toBe("answer 1");
    expect(app.requests).toHaveLength(1);
    app.dispose();
  });

  it("leaves the load to a click before the chunk is in", async () => {
    const app = searchApp();
    await settle();
    app.state.hold = true;
    const preloaded = app.preload({ view: "a", q: "web", page: "2" });
    const clicked = app.history.push("/search?view=a&q=web&page=2");
    await settle();
    expect(app.requests).toHaveLength(1);
    app.chunks[0]?.load();
    await preloaded;
    app.answers[0]?.();
    await clicked;
    await settle();
    expect(app.text()).toBe("answer 1");
    expect(app.requests).toHaveLength(1);
    app.dispose();
  });

  it("never shows what middleware answered for another value of a param no loader reads", async () => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload({ q: "web", page: "2", tenant: "a" });
    app.chunks[0]?.load();
    await preloaded;
    await app.history.push("/search?q=web&page=2&tenant=b");
    await settle();
    expect(app.text()).toBe("answer 1");
    expect(app.requests).toEqual(["/search?page=2&q=web"]);
    app.dispose();
  });

  it.each(["view", "tenant"])("doesn't reuse a click's load from before the chunk for another %s later", async (name) => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload({ q: "web", page: "2", [name]: "a" });
    const clicked = app.history.push(`/search?q=web&page=2&${name}=a`);
    app.chunks[0]?.load();
    await Promise.all([preloaded, clicked]);
    await settle();
    // The click asked with the whole query, so this answer is for `a` alone.
    expect(app.text()).toBe(name === "tenant" ? "answer 1 for a" : "answer 1");
    await app.history.push("/");
    await settle();
    await app.history.push(`/search?q=web&page=2&${name}=b`);
    await settle();
    expect(app.text()).toBe("answer 2");
    expect(app.requests).toEqual([`/search?q=web&page=2&${name}=a`, "/search?page=2&q=web"]);
    app.dispose();
  });

  it("keeps values the loader reads apart", async () => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload({ q: "web", page: "2" });
    app.chunks[0]?.load();
    await preloaded;
    await app.history.push("/search?q=db&page=2");
    await settle();
    expect(app.text()).toBe("answer 2");
    expect(app.requests).toEqual(["/search?page=2&q=web", "/search?page=2&q=db"]);
    app.dispose();
  });

  it("still drops a redirect, and asks again on the click", async () => {
    const app = searchApp();
    await settle();
    app.state.hold = true;
    app.state.gate = "signed-out";
    const preloaded = app.preload({ q: "web", page: "2" });
    app.chunks[0]?.load();
    await preloaded;
    app.answers[0]?.();
    await settle();
    expect(app.cache.has("/search?page=2&q=web")).toBe(false);
    app.state.hold = false;
    app.state.gate = "open";
    await app.history.push("/search?q=web&page=2");
    await settle();
    expect(app.text()).toBe("answer 2");
    expect(app.requests).toHaveLength(2);
    app.dispose();
  });

  it("loads a failed chunk again on the click, with the data", async () => {
    const app = searchApp();
    await settle();
    const preloaded = app.preload({ q: "web", page: "2" });
    app.chunks[0]?.fail();
    await expect(preloaded).rejects.toThrow("chunk gone");
    expect(app.requests).toEqual([]);
    const clicked = app.history.push("/search?q=web&page=2");
    await settle();
    expect(app.chunk).toHaveBeenCalledTimes(2);
    app.chunks[1]?.load();
    await clicked;
    await settle();
    expect(app.text()).toBe("answer 1");
    expect(app.requests).toHaveLength(1);
    app.dispose();
  });
});
