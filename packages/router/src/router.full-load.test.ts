// @vitest-environment jsdom
// Navigations that end in a full page load, for a new build or for a page of
// the server's own, and what is left when the user cancels that load.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, defineRoute } from "./index.js";
import {
  createBrowserHistory,
  createQueryViewHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useBeforeLeave,
  useNavigation,
  useRevalidator,
  type BeforeLeaveListener,
  type ClientRoute,
  type Revalidator,
} from "./router.js";

const text = (children: string): JSX.Element => createComponent(Dynamic<"p">, { component: "p", children });

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const captured: { revalidator?: Revalidator; navigation?: Accessor<string> } = {};
const form = { guarded: false, listener: vi.fn<BeforeLeaveListener>() };

function OrderPage(): JSX.Element {
  captured.revalidator = useRevalidator();
  captured.navigation = useNavigation().state;
  if (form.guarded) useBeforeLeave((event) => form.listener(event));
  return text("order");
}

const withData = defineRoute({ data: { item: call("machine.get", { id: "1" }) } });
const routes: readonly ClientRoute[] = [
  { id: "/order", path: "/order", page: { default: OrderPage, route: withData } },
  { id: "/stats", path: "/stats", page: { default: () => text("stats"), route: withData } },
  { id: "/late", path: "/late", page: { default: () => text("late"), route: withData } },
  { id: "/plain", path: "/plain", page: { default: () => text("plain") } },
  { id: "/app", path: "/app", page: { default: () => text("app") } },
  { id: "/moved", path: "/moved", page: { default: () => text("moved") } },
];

const server = { build: "a", expired: false };

async function fetch(url: string): Promise<Response> {
  const { pathname } = new URL(new URL(url, "http://x").searchParams.get("path") ?? "", "http://x");
  const data = { type: "data", key: "item", ok: true, data: 1 };
  const frames =
    pathname === "/app" || (server.expired && pathname === "/order")
      ? [{ type: "redirect", location: "/signin?next=1" }]
      : pathname === "/late"
        ? [data, { type: "redirect", location: "/signin?next=1" }]
        : pathname === "/moved"
          ? [{ type: "redirect", location: "/plain" }]
          : [data, { type: "done" }];
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson", "x-build-id": server.build } });
}

/** What the browser was told to load. */
interface PageLoad {
  readonly how: "assign" | "replace" | "reload";
  readonly to: string;
  /** Whether the browser would ask first. */
  readonly asks: boolean;
}

const here = (): string => window.location.pathname + window.location.search + window.location.hash;

let loads: PageLoad[] = [];
let skipped = 0;
const realNow = Date.now.bind(Date);

function skipTime(ms: number): void {
  skipped += ms;
  vi.spyOn(Date, "now").mockImplementation(() => realNow() + skipped);
}

const cleanups: (() => void)[] = [];

// Page loads go nowhere, as when the user cancels every prompt.
beforeEach(() => {
  loads = [];
  // Loads of one path within a second are one load, so each test starts later.
  skipTime(60_000);
  const real = window.location;
  const load = (how: PageLoad["how"], to: string): void => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    loads.push({ how, to, asks: event.defaultPrevented });
  };
  vi.stubGlobal("location", {
    get href() {
      return real.href;
    },
    get origin() {
      return real.origin;
    },
    get pathname() {
      return real.pathname;
    },
    get search() {
      return real.search;
    },
    get hash() {
      return real.hash;
    },
    assign: (to: string) => load("assign", to),
    replace: (to: string) => load("replace", to),
    reload: () => load("reload", here()),
  });
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  form.guarded = false;
  form.listener = vi.fn<BeforeLeaveListener>();
  Object.assign(server, { build: "a", expired: false });
  vi.unstubAllGlobals();
});

async function mount(path = "/order", drawer = false) {
  window.history.pushState(null, "", path);
  const history = createBrowserHistory();
  const onRedirect = vi.fn<(location: string, path: string) => void>();
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        history,
        cache: createSharedDataCache({ buildId: "a", fetch }),
        ...(path === "/plain" ? { onRedirect } : {}),
        get children() {
          return [createComponent(RouterView, {}), drawer ? createComponent(RouterView, { name: "drawer", history: createQueryViewHistory(history, "p") }) : undefined];
        },
      }),
    container,
  );
  cleanups.push(dispose, () => history.dispose());
  await settle();
  return { history, onRedirect, shows: () => container.textContent };
}

/** The app's own listener, which asks before every unload. */
const ask = (event: Event): void => event.preventDefault();
function guardUnload(): void {
  window.addEventListener("beforeunload", ask);
  cleanups.push(() => window.removeEventListener("beforeunload", ask));
}

describe("a page load for a new build", () => {
  it("reloads in place when nothing asks", async () => {
    const app = await mount();
    server.build = "b";
    await app.history.push("/stats#top", { from: "order" });
    await settle();
    expect(loads).toEqual([{ how: "reload", to: "/stats#top", asks: false }]);
  });

  it("keeps the URL on the page on screen when the user cancels it, each time", async () => {
    guardUnload();
    const app = await mount();
    const { length } = window.history;
    server.build = "b";
    for (let clicks = 1; clicks <= 2; clicks += 1) {
      await app.history.push("/stats");
      await vi.waitFor(() => expect(loads).toHaveLength(clicks));
      await settle();
      expect(loads.at(-1)).toEqual({ how: "assign", to: "/stats", asks: true });
      expect(here()).toBe("/order");
      expect(app.history.location()).toMatchObject({ pathname: "/order", idx: 0 });
      expect(app.shows()).toBe("order");
      expect(captured.navigation?.()).toBe("idle");
    }
    // The page the user was turned back from is all that is ahead.
    expect(window.history.length).toBe(length + 1);

    server.build = "a";
    await app.history.push("/stats");
    await settle();
    expect(app.shows()).toBe("stats");
    expect(here()).toBe("/stats");
  });

  it("puts a replaced entry back, with its state", async () => {
    guardUnload();
    const app = await mount();
    await app.history.replace("/order", { draft: 1 });
    await settle();
    server.build = "b";
    await app.history.replace("/stats");
    await vi.waitFor(() => expect(loads).toEqual([{ how: "replace", to: "/stats", asks: true }]));
    expect(app.history.location()).toMatchObject({ pathname: "/order", state: { draft: 1 }, idx: 0 });
    expect(app.shows()).toBe("order");
  });

  it("goes forward again when the user cancels a Back", async () => {
    guardUnload();
    const app = await mount("/stats");
    await app.history.push("/order");
    await settle();
    expect(app.shows()).toBe("order");
    // Not in the cache any more, so Back asks for it.
    server.build = "b";
    skipTime(60_000);
    app.history.go(-1);
    await vi.waitFor(() => expect(loads).toEqual([{ how: "assign", to: "/stats", asks: true }]));
    expect(here()).toBe("/order");
    expect(app.history.location().idx).toBe(1);
    expect(app.shows()).toBe("order");
  });

  it("doesn't ask again after a leave listener agreed", async () => {
    form.guarded = true;
    const app = await mount();
    server.build = "b";
    await app.history.push("/stats");
    await settle();
    expect(form.listener).toHaveBeenCalledOnce();
    expect(loads).toEqual([{ how: "reload", to: "/stats", asks: false }]);
  });

  it("asks once, with the listener's page still guarded, when another listener holds the page back", async () => {
    form.guarded = true;
    guardUnload();
    const app = await mount();
    server.build = "b";
    await app.history.push("/stats");
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    await settle();
    // The way back to the page is no navigation the listener has to agree to.
    expect(form.listener).toHaveBeenCalledOnce();
    expect(here()).toBe("/order");
    expect(app.shows()).toBe("order");

    form.listener.mockImplementation((event) => event.preventDefault());
    await expect(app.history.push("/stats")).resolves.toBe(false);
  });

  it("asks for a leave listener that never got to agree", async () => {
    form.guarded = true;
    await mount();
    server.build = "b";
    captured.revalidator?.revalidate().catch(() => undefined);
    await settle();
    expect(form.listener).not.toHaveBeenCalled();
    expect(loads).toEqual([{ how: "reload", to: "/order", asks: true }]);
  });

  it("guards the tab again once a navigation the listener agreed to has landed", async () => {
    form.guarded = true;
    const app = await mount();
    await app.history.push("/order#notes");
    await settle();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("several views that find out about a new build", () => {
  it("start one page load", async () => {
    guardUnload();
    const app = await mount("/order?p=/stats", true);
    expect(app.shows()).toBe("orderstats");
    server.build = "b";
    await expect(captured.revalidator?.revalidate()).rejects.toMatchObject({ name: "DataLoadError" });
    expect(loads).toHaveLength(1);
  });

  it("put a drawer the navigation closed back on the page on screen", async () => {
    guardUnload();
    const app = await mount("/order?p=/stats", true);
    server.build = "b";
    await app.history.push("/late");
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    await settle();
    expect(loads).toEqual([{ how: "assign", to: "/late", asks: true }]);
    expect(here()).toBe("/order?p=/stats");
    expect(app.shows()).toBe("orderstats");
  });

  it("take back a drawer that was to open", async () => {
    guardUnload();
    const app = await mount("/order", true);
    server.build = "b";
    await app.history.push("/order?p=/stats");
    await vi.waitFor(() => expect(loads).toHaveLength(1));
    await settle();
    expect(loads).toEqual([{ how: "assign", to: "/order?p=/stats", asks: true }]);
    expect(here()).toBe("/order");
    expect(app.shows()).toBe("order");
  });
});

describe("revalidate() in a page load for a new build", () => {
  it("rejects when the user cancels the load", async () => {
    guardUnload();
    const app = await mount();
    server.build = "b";
    const done = captured.revalidator?.revalidate();
    await settle();
    expect(captured.revalidator?.state()).toBe("loading");
    await expect(done).rejects.toMatchObject({ name: "DataLoadError", code: "network_error" });
    flush();
    expect(captured.revalidator?.state()).toBe("idle");
    expect(here()).toBe("/order");
    expect(app.shows()).toBe("order");
    expect(loads).toHaveLength(1);
  });

  it("waits while the browser leaves", async () => {
    await mount();
    server.build = "b";
    const settled = vi.fn<() => void>();
    captured.revalidator?.revalidate().then(settled, settled);
    await sleep(1300);
    expect(loads).toEqual([{ how: "reload", to: "/order", asks: false }]);
    expect(settled).not.toHaveBeenCalled();
  });
});

describe("a redirect to a path no route matches", () => {
  it("loads that page in full, in the entry of the link", async () => {
    const app = await mount();
    await app.history.push("/app");
    await settle();
    expect(loads).toEqual([{ how: "replace", to: "/signin?next=1", asks: false }]);
    expect(app.shows()).toBe("order");
  });

  it("does so for a loader's redirect too", async () => {
    const app = await mount();
    await app.history.push("/late");
    await settle();
    expect(loads).toEqual([{ how: "replace", to: "/signin?next=1", asks: false }]);
  });

  it("keeps the URL on the page on screen when the user cancels it", async () => {
    guardUnload();
    const app = await mount();
    await app.history.push("/app");
    await vi.waitFor(() => expect(loads).toEqual([{ how: "assign", to: "/signin?next=1", asks: true }]));
    expect(here()).toBe("/order");
    expect(app.history.location().pathname).toBe("/order");
    expect(app.shows()).toBe("order");
  });

  it("rejects a revalidation when the user cancels it", async () => {
    guardUnload();
    await mount();
    server.expired = true;
    await expect(captured.revalidator?.revalidate()).rejects.toMatchObject({ name: "DataLoadError" });
    expect(loads).toEqual([{ how: "replace", to: "/signin?next=1", asks: true }]);
  });

  it("stays in the app for a route, and leaves it all to onRedirect", async () => {
    const app = await mount();
    await app.history.push("/moved");
    await settle();
    expect(app.shows()).toBe("plain");

    const own = await mount("/plain");
    await own.history.push("/app");
    await settle();
    expect(own.onRedirect).toHaveBeenCalledExactlyOnceWith("/signin?next=1", "/app");
    expect(loads).toEqual([]);
  });
});
