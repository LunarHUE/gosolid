// @vitest-environment jsdom
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, createContext, flush, merge, useContext, type Component } from "solid-js";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cap, clearClientCapabilities, createMemoryHistory, defineClientCapability, defineData, param, type DataRead, type RouterHistory } from "./index.js";
import { createSharedDataCache, Link, RouterProvider, RouterView, useNavigate, type ClientRoute, type HotEvents, type RouteModule } from "./router.js";

const machineData = defineData({ summary: cap("machine.get", { id: param("id") }) });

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
  data: machineData,
  search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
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

  it("keeps the page it was on when the middleware answers with a status", async () => {
    const page = createMemoryHistory(["/machines/m1"]);
    const onStatus = vi.fn<(status: number, path: string) => void>();
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes,
          cache: createSharedDataCache({ fetch: guardedFetch() }),
          onStatus,
          get children() {
            return createComponent(RouterView, { history: page });
          },
        }),
      container,
    );
    await settle();
    await page.push("/machines/denied");
    await settle();
    expect(onStatus).toHaveBeenCalledWith(403, "/machines/denied");
    expect(container.textContent).toBe("no-app|dark|m1|overview|m1.lab");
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
