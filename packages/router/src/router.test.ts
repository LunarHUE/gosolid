// @vitest-environment jsdom
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, createContext, Errored, flush, merge, useContext, type Component } from "solid-js";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appHead, routes as titledRoutes, titles } from "./fixtures/head-app.js";
import { cap, clearClientCapabilities, defineClientCapability, param, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  Link,
  preloadRoutes,
  RouterProvider,
  RouterView,
  useNavigate,
  useViewStatus,
  type ClientRoute,
  type HotEvents,
  type RouteErrorProps,
  type RouteModule,
  type RouterHistory,
  type ViewStatusProps,
} from "./router.js";

const machineData = { summary: cap("machine.get", { id: param("id") }) };

function stream(id: string): Response {
  const lines = [
    { type: "match", buildId: "b1", route: "/machines/[id]", params: { id } },
    { type: "data", key: "summary", ok: true, data: { id, hostname: `${id}.lab` } },
    { type: "done" },
  ];
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
    headers: { "content-type": "application/x-ndjson" },
  });
}

/** A fetch that answers every `/_data` path and records which it was asked for. */
function fakeFetch() {
  const paths: string[] = [];
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    paths.push(path);
    return Promise.resolve(stream(path.split("/").pop() ?? ""));
  });
  return { fetch, paths };
}

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

const App = createContext("no-app");
const Theme = createContext("light");

interface MachineProps {
  readonly params: { readonly id: string };
  readonly search: () => { readonly tab: string };
  readonly data: { readonly summary: DataRead<{ readonly hostname: string }> };
}

function MachinePage(props: MachineProps): JSX.Element {
  const app = useContext(App);
  const theme = useContext(Theme);
  return el("p", {
    class: "machine",
    get children() {
      return `${app}|${theme}|${props.params.id}|${props.search().tab}|${props.data.summary.data()?.hostname ?? "loading"}`;
    },
  });
}

const machinePage: RouteModule = {
  default: MachinePage,
  route: { data: machineData, search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }) },
};

const themeLayout: RouteModule = {
  default: (props: { readonly children: JSX.Element }) =>
    createComponent(Theme, {
      value: "dark",
      get children() {
        return props.children;
      },
    }),
};

function Home(): JSX.Element {
  const navigate = useNavigate();
  return el("div", {
    get children() {
      return [
        createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: "m3" }, preload: "intent", class: "to-m3", children: "m3" }),
        el("button", { class: "go", onClick: () => void navigate("/machines/[id]", { params: { id: "m4" } }), children: "go" }),
      ];
    },
  });
}

function mount(options: { routes: readonly ClientRoute[]; page: RouterHistory; peek?: RouterHistory; fetch: (url: string) => Promise<Response>; hot?: HotEvents }) {
  const container = document.createElement("div");
  document.body.append(container);
  const cache = createSharedDataCache({ fetch: options.fetch });
  const dispose = render(
    () =>
      createComponent(App, {
        value: "app",
        get children() {
          return createComponent(RouterProvider, {
            routes: options.routes,
            cache,
            hot: options.hot,
            get children() {
              const views = [createComponent(RouterView, { name: "page", history: options.page })];
              if (options.peek !== undefined) views.push(createComponent(RouterView, { name: "peek", history: options.peek, skipLayout: true }));
              return views.map((view, i) => el("section", { id: i === 0 ? "page" : "peek", children: view }));
            },
          });
        },
      }),
    container,
  );
  const text = (id: string): string => container.querySelector(`#${id}`)?.textContent ?? "";
  return {
    container,
    cache,
    text,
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

const homeRoute: ClientRoute = { id: "/", path: "/{$}", page: { default: Home } };
const machineRoute: ClientRoute = { id: "/machines/[id]", path: "/machines/{id}", layouts: [themeLayout], page: machinePage };
const routes: readonly ClientRoute[] = [homeRoute, machineRoute];

beforeEach(() => clearClientCapabilities());
afterEach(() => clearClientCapabilities());

describe("RouterView", () => {
  it("keeps a shared layout and an unchanged page mounted across navigations", async () => {
    const { fetch } = fakeFetch();
    let layoutMounts = 0;
    let pageMounts = 0;
    const counted: RouteModule = {
      default: (props: { readonly children: JSX.Element }) => {
        layoutMounts += 1;
        return el("div", {
          get children() {
            return props.children;
          },
        });
      },
    };
    const page = (name: string): RouteModule => ({
      default: () => {
        pageMounts += 1;
        return el("p", { children: name });
      },
    });
    const history = createMemoryHistory(["/a"]);
    const view = mount({
      routes: [
        { id: "/a", path: "/a", layouts: [themeLayout, counted], page: page("a") },
        { id: "/b", path: "/b", layouts: [themeLayout, counted], page: page("b") },
      ],
      page: history,
      fetch,
    });
    await settle();
    expect([layoutMounts, pageMounts]).toEqual([1, 1]);

    await history.push("/a?tab=logs");
    await settle();
    expect([layoutMounts, pageMounts]).toEqual([1, 1]);

    await history.push("/b");
    await settle();
    expect(view.text("page")).toBe("b");
    expect([layoutMounts, pageMounts]).toEqual([1, 2]);
    view.dispose();
  });

  it("renders two views over their own histories with standard useContext", async () => {
    const { fetch, paths } = fakeFetch();
    const view = mount({ routes, page: createMemoryHistory(["/machines/m1?tab=logs"]), peek: createMemoryHistory(["/machines/m2"]), fetch });
    await settle();
    // The page sees the app's context and the one its layout provides; the peek skips the layout.
    expect(view.text("page")).toBe("app|dark|m1|logs|m1.lab");
    expect(view.text("peek")).toBe("app|light|m2|overview|m2.lab");
    expect(paths).toEqual(["/machines/m1", "/machines/m2"]);
    view.dispose();
  });

  it("promotes the peek's path to the page from the shared cache, with no new request", async () => {
    const { fetch, paths } = fakeFetch();
    const page = createMemoryHistory(["/machines/m1"]);
    const view = mount({ routes, page, peek: createMemoryHistory(["/machines/m2"]), fetch });
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);

    await page.push("/machines/m2");
    await settle();
    expect(view.text("page")).toBe("app|dark|m2|overview|m2.lab");
    expect(paths).toEqual(["/machines/m1", "/machines/m2"]);
    view.dispose();
  });

  it("loads route chunks on demand and renders a fallback for unmatched paths", async () => {
    const { fetch } = fakeFetch();
    const loader = vi.fn<() => Promise<RouteModule>>(() => Promise.resolve(machinePage));
    const lazyRoutes: ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", page: loader }];
    const page = createMemoryHistory(["/machines/m1"]);
    const view = mount({ routes: lazyRoutes, page, fetch });
    await settle();
    expect(view.text("page")).toBe("app|light|m1|overview|m1.lab");

    await page.push("/nowhere");
    await settle();
    expect(view.text("page")).toBe("");
    expect(loader).toHaveBeenCalledTimes(1);
    view.dispose();
  });

  it("reloads the data on screen when the Go server restarts", async () => {
    const { fetch, paths } = fakeFetch();
    const listeners = new Set<() => void>();
    const hot: HotEvents = { on: (_, listener) => listeners.add(listener), off: (_, listener) => listeners.delete(listener) };
    const view = mount({ routes, page: createMemoryHistory(["/machines/m1"]), peek: createMemoryHistory(["/machines/m2"]), fetch, hot });
    await settle();
    expect(listeners.size).toBe(1);

    for (const listener of listeners) listener();
    await settle();
    expect(paths).toEqual(["/machines/m1", "/machines/m2", "/machines/m1", "/machines/m2"]);
    expect(view.text("page")).toBe("app|dark|m1|overview|m1.lab");
    view.dispose();
    expect(listeners.size).toBe(0);
  });
});

// Answers /machines/m1 with data, /machines/denied with a 403 status frame
// and /machines/away with a redirect frame to /machines/m1.
function guardedFetch() {
  return vi.fn<(url: string) => Promise<Response>>((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    const id = path.split("/").pop() ?? "";
    if (id !== "denied" && id !== "away") return Promise.resolve(stream(id));
    const lines = [
      { type: "match", buildId: "b1", route: "/machines/[id]", params: { id } },
      id === "denied" ? { type: "status", status: 403 } : { type: "redirect", location: "/machines/m1" },
    ];
    return Promise.resolve(
      new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }),
    );
  });
}

describe("middleware on navigation", () => {
  it("never renders a route the middleware redirects away from", async () => {
    const page = createMemoryHistory(["/"]);
    const rendered: string[] = [];
    const spy: RouteModule = {
      ...machinePage,
      default: (props: MachineProps) => {
        rendered.push(props.params.id);
        return MachinePage(props);
      },
    };
    const view = mount({ routes: [homeRoute, { ...machineRoute, page: spy }], page, fetch: guardedFetch() });
    await settle();
    await page.push("/machines/away");
    await settle();
    expect(page.location().pathname).toBe("/machines/m1");
    expect(view.text("page")).toBe("app|dark|m1|overview|m1.lab");
    expect(rendered).toEqual(["m1"]);
    view.dispose();
  });

  it("shows the status inside the shared layouts when the middleware answers with one", async () => {
    const page = createMemoryHistory(["/machines/m1"]);
    const onStatus = vi.fn<(status: number, path: string) => void>();
    const seen: (number | undefined)[] = [];
    const Status = (props: ViewStatusProps): JSX.Element => {
      const status = useViewStatus();
      return el("p", {
        class: "status",
        get children() {
          seen.push(status());
          return `${props.status} at ${props.pathname}`;
        },
      });
    };
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes,
          cache: createSharedDataCache({ fetch: guardedFetch() }),
          onStatus,
          history: page,
          get children() {
            return createComponent(RouterView, { status: Status });
          },
        }),
      container,
    );
    await settle();
    await page.push("/machines/denied");
    await settle();
    expect(onStatus).toHaveBeenCalledWith(403, "/machines/denied");
    // The page is gone, the shared theme layout stays, and the title says why.
    expect(container.textContent).toBe("403 at /machines/denied");
    expect(seen.at(-1)).toBe(403);
    expect(document.title).toBe("403");

    // The next navigation clears it.
    await page.push("/machines/m1");
    await settle();
    expect(container.textContent).toBe("no-app|dark|m1|overview|m1.lab");
    dispose();
  });

  it("shows a plain alert for a status without a status component", async () => {
    const page = createMemoryHistory(["/machines/m1"]);
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes,
          cache: createSharedDataCache({ fetch: guardedFetch() }),
          history: page,
          get children() {
            return createComponent(RouterView, {});
          },
        }),
      container,
    );
    await settle();
    await page.push("/machines/denied");
    await settle();
    expect(container.querySelector("p[role=alert]")?.textContent).toBe("The server answered 403.");
    dispose();
  });
});

describe("Link and useNavigate", () => {
  it("preloads on intent once, then navigates on click without another request", async () => {
    const { fetch, paths } = fakeFetch();
    const page = createMemoryHistory(["/"]);
    const view = mount({ routes, page, fetch });
    await settle();
    const anchor = view.container.querySelector("a.to-m3");
    if (!(anchor instanceof HTMLAnchorElement)) throw new Error("no link");
    expect(anchor.getAttribute("href")).toBe("/machines/m3");

    anchor.dispatchEvent(new Event("pointerenter"));
    anchor.dispatchEvent(new FocusEvent("focus"));
    // Past the default 50ms intent delay.
    await new Promise((resolve) => setTimeout(resolve, 80));
    await settle();
    expect(paths).toEqual(["/", "/machines/m3"]);

    anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(page.location().pathname).toBe("/machines/m3");
    expect(view.text("page")).toBe("app|dark|m3|overview|m3.lab");
    expect(paths).toEqual(["/", "/machines/m3"]);
    view.dispose();
  });

  it("leaves modified clicks to the browser", async () => {
    const { fetch } = fakeFetch();
    const page = createMemoryHistory(["/"]);
    const view = mount({ routes, page, fetch });
    await settle();
    const anchor = view.container.querySelector("a.to-m3");
    // Records whether the router took the click, then stops jsdom from following the link.
    let taken: boolean | undefined;
    const record = (event: Event): void => {
      taken = event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", record);
    anchor?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, metaKey: true }));
    window.removeEventListener("click", record);
    await settle();
    expect(taken).toBe(false);
    expect(page.location().pathname).toBe("/");
    view.dispose();
  });

  it("navigates the nearest view from useNavigate", async () => {
    const { fetch } = fakeFetch();
    const page = createMemoryHistory(["/"]);
    const view = mount({ routes, page, fetch });
    await settle();
    view.container.querySelector<HTMLButtonElement>("button.go")?.click();
    await settle();
    expect(view.text("page")).toBe("app|dark|m4|overview|m4.lab");
    view.dispose();
  });
});

describe("client capabilities in views", () => {
  it("hands loaded values to hydrate with the call's input", async () => {
    const { fetch } = fakeFetch();
    const hydrate = vi.fn<(input: { readonly id: string }, payload: unknown) => void>();
    defineClientCapability("machine.get", { hydrate });
    const view = mount({ routes, page: createMemoryHistory(["/machines/m1"]), fetch });
    await settle();
    expect(hydrate).toHaveBeenCalledWith({ id: "m1" }, { id: "m1", hostname: "m1.lab" });
    expect(hydrate).toHaveBeenCalledTimes(1);
    view.dispose();
  });

  it("reads a key from subscribe instead of /_data", async () => {
    const { fetch } = fakeFetch();
    const subscribe = vi.fn<(input: { readonly id: string }) => DataRead<{ readonly id: string; readonly hostname: string }>>(
      (input: { readonly id: string }): DataRead<{ readonly id: string; readonly hostname: string }> => ({
        data: () => ({ id: input.id, hostname: "live" }),
        status: () => "success",
        error: () => undefined,
        retry: () => {},
      }),
    );
    defineClientCapability("machine.get", { subscribe });
    const view = mount({ routes, page: createMemoryHistory(["/machines/m1"]), fetch });
    await settle();
    expect(view.text("page")).toBe("app|dark|m1|overview|live");
    expect(subscribe).toHaveBeenCalledWith({ id: "m1" });
    view.dispose();
  });
});

function show(table: readonly ClientRoute[], page: RouterHistory, view: Record<string, unknown> = {}) {
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes: table,
        history: page,
        cache: createSharedDataCache({ fetch: guardedFetch() }),
        get children() {
          return createComponent(RouterView, view);
        },
      }),
    container,
  );
  return { container, dispose };
}

// Route modules for the error boundary tests: a layout, an error view and a module that throws.
const wrap = (name: string): RouteModule => ({
  default: (props: { readonly children: JSX.Element }) =>
    el("div", {
      class: name,
      get children() {
        return props.children;
      },
    }),
});
const catcher = (name: string, seen?: (props: RouteErrorProps) => void): RouteModule => ({
  default: (props: RouteErrorProps) => {
    seen?.(props);
    return `${name} caught ${props.error instanceof Error ? props.error.message : "?"} at ${JSON.stringify(props.params)}`;
  },
});
const thrower = (message: string): RouteModule => ({
  default: () => {
    throw new Error(message);
  },
});

describe("generated route tables", () => {
  const missing: RouteModule = { default: (props: { readonly params: object }) => el("p", { class: "missing", children: `missing ${JSON.stringify(props.params)}` }) };
  const notFound: ClientRoute = { id: "not-found", path: "/_not-found", layouts: [themeLayout], page: () => Promise.resolve(missing) };

  it("shows the not-found route for a path nothing matches, and never matches it by path", async () => {
    const page = createMemoryHistory(["/nowhere"]);
    const { container, dispose } = show([homeRoute, notFound], page);
    await settle();
    expect(container.textContent).toBe("missing {}");
    await page.push("/_not-found");
    await settle();
    expect(container.textContent).toBe("missing {}");
    await page.push("/");
    await settle();
    expect(container.querySelector("a.to-m3")).not.toBeNull();
    dispose();
  });

  it("renders an optional catch-all on its base path and below it", async () => {
    const guide: RouteModule = { default: (props: { readonly params: { readonly slug: string } }) => el("p", {
          get children() {
            return `guide [${props.params.slug}]`;
          },
        }),
    };
    const guides: ClientRoute = { id: "/guides/[[...slug]]", path: "/guides/{slug...}", optionalSplat: true, page: guide };
    const page = createMemoryHistory(["/guides"]);
    const { container, dispose } = show([guides, notFound], page);
    await settle();
    expect(container.textContent).toBe("guide []");
    await page.push("/guides/a/b");
    await settle();
    expect(container.textContent).toBe("guide [a/b]");
    await page.push("/guide");
    await settle();
    expect(container.textContent).toBe("missing {}");
    dispose();
  });

  it("needs a history from the view or the provider", () => {
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes: [homeRoute],
          get children() {
            return createComponent(Errored, {
              fallback: (error) => String(error()),
              get children() {
                return createComponent(RouterView, {});
              },
            });
          },
        }),
      container,
    );
    expect(container.textContent).toContain("<RouterView> needs a history");
    dispose();
  });

  it("lets a notFound prop win over the not-found route", async () => {
    const { container, dispose } = show([homeRoute, notFound], createMemoryHistory(["/nowhere"]), {
      notFound: (props: { readonly pathname: string }) => `no page at ${props.pathname}`,
    });
    await settle();
    expect(container.textContent).toBe("no page at /nowhere");
    dispose();
  });

  it("renders the nearest error module when the page throws, and reset renders it again", async () => {
    let fail = true;
    const broken: RouteModule = {
      default: () => {
        if (fail) throw new Error("boom");
        return "fixed";
      },
    };
    let retry: (() => void) | undefined;
    const outer: RouteModule = { default: () => "outer" };
    const inner: RouteModule = {
      default: (props: RouteErrorProps) => {
        retry = props.reset;
        return `caught ${props.error instanceof Error ? props.error.message : "?"}`;
      },
    };
    const route: ClientRoute = { id: "/", path: "/", errors: [outer, inner], page: broken };
    const { container, dispose } = show([route], createMemoryHistory(["/"]));
    await settle();
    expect(container.textContent).toBe("caught boom");
    fail = false;
    retry?.();
    await settle();
    expect(container.textContent).toBe("fixed");
    dispose();
  });

  describe("error boundaries", () => {
    it("keeps a page crash inside the layouts above its nearest error module", async () => {
      const route: ClientRoute = {
        id: "/machines/[id]",
        path: "/machines/{id}",
        layouts: [wrap("outer"), wrap("inner")],
        errors: [catcher("root"), catcher("machine")],
        errorLevels: [1, 2],
        page: thrower("page boom"),
      };
      const { container, dispose } = show([route], createMemoryHistory(["/machines/m1"]));
      await settle();
      expect(container.querySelector(".outer > .inner")?.textContent).toBe(`machine caught page boom at {"id":"m1"}`);
      dispose();
    });

    it("catches a layout crash in the boundary above that layout", async () => {
      const route: ClientRoute = {
        id: "/",
        path: "/",
        layouts: [wrap("outer"), thrower("layout boom")],
        errors: [catcher("root"), catcher("inner")],
        errorLevels: [1, 2],
        page: { default: () => "page" },
      };
      const { container, dispose } = show([route], createMemoryHistory(["/"]));
      await settle();
      expect(container.querySelector(".outer")?.textContent).toBe("root caught layout boom at {}");
      dispose();
    });

    it("moves the boundary of a skipped layout to the first level the view renders", async () => {
      const route: ClientRoute = {
        id: "/",
        path: "/",
        layouts: [thrower("never rendered")],
        errors: [catcher("root")],
        errorLevels: [0],
        page: thrower("page boom"),
      };
      const { container, dispose } = show([route], createMemoryHistory(["/"]), { skipLayout: true });
      await settle();
      expect(container.textContent).toBe("root caught page boom at {}");
      dispose();
    });

    it("loads failed data keys again on reset, then renders the page", async () => {
      let fail = true;
      const fetch = vi.fn<(url: string) => Promise<Response>>(() => {
        const frame = fail
          ? { type: "data", key: "summary", ok: false, error: { code: "loader_failed", message: "down" } }
          : { type: "data", key: "summary", ok: true, data: { id: "m1", hostname: "m1.lab" } };
        const lines = [{ type: "match", buildId: "b1", route: "/machines/[id]", params: { id: "m1" } }, frame, { type: "done" }];
        return Promise.resolve(new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
      });
      const page: RouteModule = {
        route: { data: machineData },
        default: (props: MachineProps) =>
          el("p", {
            get children() {
              const error = props.data.summary.error();
              if (error !== undefined) throw error;
              return props.data.summary.data()?.hostname ?? "loading";
            },
          }),
      };
      let reset: (() => void) | undefined;
      const route: ClientRoute = {
        id: "/machines/[id]",
        path: "/machines/{id}",
        errors: [catcher("machine", (props) => (reset = props.reset))],
        page,
      };
      const container = document.createElement("div");
      const dispose = render(
        () =>
          createComponent(RouterProvider, {
            routes: [route],
            history: createMemoryHistory(["/machines/m1"]),
            cache: createSharedDataCache({ fetch }),
            get children() {
              return createComponent(RouterView, {});
            },
          }),
        container,
      );
      await settle();
      expect(container.textContent).toBe(`machine caught gosolid[GS601]: down at {"id":"m1"}`);
      expect(fetch).toHaveBeenCalledTimes(1);
      fail = false;
      reset?.();
      await settle();
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(container.textContent).toBe("m1.lab");
      dispose();
    });
  });

  it("preloadRoutes loads the matched route's modules, or the not-found route's", async () => {
    const table: readonly ClientRoute[] = [{ ...machineRoute, page: () => Promise.resolve(machinePage), layouts: [() => Promise.resolve(themeLayout)] }, notFound];
    const loaded = await preloadRoutes(table, "/machines/m1");
    expect(loaded[0]).toMatchObject({ page: machinePage, layouts: [themeLayout], errors: [] });
    expect(loaded[1]).toBe(table[1]);
    const missed = await preloadRoutes(table, "/nowhere");
    expect(missed[1]?.page).toBe(missing);
    expect(missed[0]).toBe(table[0]);
    expect(await preloadRoutes([homeRoute], "/nowhere")).toEqual([homeRoute]);
  });
});

describe("title templates on navigation", () => {
  it("sets the titles the server renders, path after path", async () => {
    const page = createMemoryHistory(["/docs/print"]);
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes: titledRoutes,
          head: appHead,
          cache: createSharedDataCache({ fetch: fakeFetch().fetch }),
          history: page,
          get children() {
            return createComponent(RouterView, {});
          },
        }),
      container,
    );
    await settle();
    expect(document.title).toBe("Print view");
    for (const [path, title] of titles) {
      await page.push(path);
      await settle();
      expect([path, document.title]).toEqual([path, title]);
    }
    dispose();
  });
});
