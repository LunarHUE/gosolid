// @vitest-environment jsdom
// Active links, the view state hooks and revalidation in the browser.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { call, defineRoute, param, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  isLinkActive,
  Link,
  RouterProvider,
  RouterView,
  useLocation,
  useNavigation,
  useParams,
  useRevalidator,
  useRouteMatches,
  useRouteMeta,
  useRouter,
  type ClientRoute,
  type Navigation,
  type Revalidator,
  type Router,
  type RouterHistory,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

function ndjson(lines: readonly unknown[]): Response {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

/**
 * Answers `/machines/<id>` with `<id>.<version>`, where `version` counts the
 * loads of that path. `expired` turns every later load into a redirect frame
 * to `/login`, as middleware does when the session ran out.
 */
function versionedFetch() {
  const loads = new Map<string, number>();
  const state = { expired: false, hold: undefined as Promise<void> | undefined };
  const fetch = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    const version = (loads.get(path) ?? 0) + 1;
    loads.set(path, version);
    if (state.hold !== undefined) await state.hold;
    if (!path.startsWith("/machines/")) return ndjson([{ type: "done" }]);
    if (state.expired) return ndjson([{ type: "redirect", location: "/login" }]);
    const id = path.split("/").pop() ?? "";
    return ndjson([{ type: "data", key: "summary", ok: true, data: { hostname: `${id}.${version}` } }, { type: "done" }]);
  });
  return { fetch, state };
}

const captured: { navigation?: Navigation | undefined; revalidator?: Revalidator | undefined; router?: Router | undefined } = {};

function Probe(): JSX.Element {
  const location = useLocation();
  const params = useParams<{ readonly id?: string }>();
  captured.navigation = useNavigation();
  captured.revalidator = useRevalidator();
  captured.router = useRouter();
  return el("output", {
    get children() {
      return `${location().pathname}${location().search}|${params().id ?? "-"}`;
    },
  });
}

function Nav(): JSX.Element {
  return el("nav", {
    get children() {
      return [
        createComponent(Link<"/">, { to: "/", id: "home", children: "home" }),
        createComponent(Link<"/docs/[...path]">, {
          to: "/docs/[...path]",
          params: { path: "guide" },
          id: "guide",
          class: "nav",
          activeClass: "on",
          inactiveClass: "off",
          children: "guide",
        }),
        createComponent(Link<"/docs/[...path]">, { to: "/docs/[...path]", params: { path: "guide" }, id: "guide-exact", activeOptions: { exact: true }, children: "exact" }),
        createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: "m1" }, id: "m1", children: "m1" }),
        createComponent(Link<"/machines/[id]">, {
          to: "/machines/[id]",
          params: { id: "m1" },
          search: { tab: "logs" },
          id: "m1-logs",
          activeOptions: { includeSearch: true },
          children: "logs",
        }),
      ];
    },
  });
}

const layout = {
  default: (props: { readonly children: JSX.Element }) => [createComponent(Nav, {}), createComponent(Probe, {}), props.children],
};

function MachinePage(props: { readonly data: { readonly summary: DataRead<{ readonly hostname: string }> } }): JSX.Element {
  return el("p", {
    class: "machine",
    get children() {
      return props.data.summary.data()?.hostname ?? "loading";
    },
  });
}

const machineRoute = defineRoute({ data: { summary: call("machine.get", { id: param("id") }) } });
const blank = { default: () => el("p", { children: "blank" }) };

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", layouts: [layout], page: blank },
  { id: "/docs/[...path]", path: "/docs/{path...}", layouts: [layout], page: blank },
  { id: "/login", path: "/login", layouts: [layout], page: blank },
  { id: "/machines/[id]", path: "/machines/{id}", layouts: [layout], page: { default: MachinePage, route: machineRoute } },
];

function mount(page: RouterHistory, fetch: (url: string) => Promise<Response>, slow?: () => Promise<void>) {
  const container = document.createElement("div");
  document.body.append(container);
  const lazy: readonly ClientRoute[] =
    slow === undefined
      ? routes
      : routes.map((route) =>
          route.id === "/machines/[id]" ? { ...route, page: async () => slow().then(() => ({ default: MachinePage, route: machineRoute })) } : route,
        );
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes: lazy,
        cache: createSharedDataCache({ fetch }),
        get children() {
          return createComponent(RouterView, { history: page });
        },
      }),
    container,
  );
  const find = (selector: string): Element | null => container.querySelector(selector);
  return {
    find,
    text: (selector: string): string => find(selector)?.textContent ?? "",
    active: (): string[] => Array.from(container.querySelectorAll("a[data-active]"), (a) => a.id),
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

afterEach(() => {
  captured.navigation = undefined;
  captured.revalidator = undefined;
  captured.router = undefined;
});

function at(path: string) {
  const [pathname = "", search = ""] = path.split("?");
  return { pathname, search: search === "" ? "" : `?${search}`, hash: "", state: undefined, idx: 0 };
}

/** A promise and the function that resolves it. */
function gate(): { readonly promise: Promise<void>; readonly release: () => void } {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release: () => release?.() };
}

describe("isLinkActive", () => {
  it("matches / exactly and other paths on segment boundaries", () => {
    expect(isLinkActive("/", at("/"))).toBe(true);
    expect(isLinkActive("/", at("/machines"))).toBe(false);
    expect(isLinkActive("/machines", at("/machines"))).toBe(true);
    expect(isLinkActive("/machines", at("/machines/m1"))).toBe(true);
    expect(isLinkActive("/machines/", at("/machines/m1"))).toBe(true);
    expect(isLinkActive("/machine", at("/machines"))).toBe(false);
    expect(isLinkActive("/machines", at("/machinesx"))).toBe(false);
  });

  it("matches a static non-ASCII path however either side is escaped", () => {
    for (const href of ["/café", "/caf%C3%A9", "/caf%c3%a9/"]) {
      for (const path of ["/café", "/caf%C3%A9", "/caf%C3%A9/"]) {
        expect(isLinkActive(href, at(path), { exact: true })).toBe(true);
      }
      expect(isLinkActive(href, at("/caf%C3%A9/menu"))).toBe(true);
      expect(isLinkActive(href, at("/caf%C3%A9s"))).toBe(false);
      expect(isLinkActive(href, at("/cafe"))).toBe(false);
    }
    // An escaped slash is part of its segment.
    expect(isLinkActive("/tags/a", at("/tags/a%2Fb"))).toBe(false);
    expect(isLinkActive("/tags/a%2Fb", at("/tags/a/b"))).toBe(false);
    expect(isLinkActive("/bad%", at("/bad%"))).toBe(true);
  });

  it("matches exactly with exact, and / as a prefix when exact is false", () => {
    expect(isLinkActive("/machines", at("/machines/m1"), { exact: true })).toBe(false);
    expect(isLinkActive("/machines", at("/machines/"), { exact: true })).toBe(true);
    expect(isLinkActive("/", at("/machines"), { exact: false })).toBe(true);
  });

  it("ignores the query unless includeSearch, which needs every param of the link", () => {
    expect(isLinkActive("/list?tab=a", at("/list?tab=b"))).toBe(true);
    expect(isLinkActive("/list?tab=a", at("/list?tab=b"), { includeSearch: true })).toBe(false);
    expect(isLinkActive("/list?tab=a", at("/list?q=x&tab=a"), { includeSearch: true })).toBe(true);
    expect(isLinkActive("/list", at("/list?tab=a"), { includeSearch: true })).toBe(true);
  });
});

describe("active Link", () => {
  it("marks the links that match the view's location and follows navigation", async () => {
    const { fetch } = versionedFetch();
    const page = createMemoryHistory(["/"]);
    const view = mount(page, fetch);
    await settle();
    expect(view.active()).toEqual(["home"]);
    expect(view.find("#home")?.getAttribute("aria-current")).toBe("page");
    expect(view.find("#guide")?.getAttribute("aria-current")).toBeNull();
    expect(view.find("#guide")?.getAttribute("class")).toBe("nav off");

    await page.push("/docs/guide");
    await settle();
    expect(view.active()).toEqual(["guide", "guide-exact"]);
    expect(view.find("#guide")?.getAttribute("class")).toBe("nav on");

    await page.push("/docs/guide/intro");
    await settle();
    expect(view.active()).toEqual(["guide"]);
    expect(view.find("#guide-exact")?.hasAttribute("aria-current")).toBe(false);

    await page.push("/docs/guides");
    await settle();
    expect(view.active()).toEqual([]);
    expect(view.find("#guide")?.getAttribute("class")).toBe("nav off");

    await page.push("/machines/m1");
    await settle();
    expect(view.active()).toEqual(["m1"]);

    await page.push("/machines/m1?tab=logs");
    await settle();
    expect(view.active()).toEqual(["m1", "m1-logs"]);
    view.dispose();
  });
});

describe("view state hooks", () => {
  it("read the location and params of the view", async () => {
    const { fetch } = versionedFetch();
    const page = createMemoryHistory(["/machines/m1?tab=logs"]);
    const view = mount(page, fetch);
    await settle();
    expect(view.text("output")).toBe("/machines/m1?tab=logs|m1");

    await page.push("/machines/m2");
    await settle();
    expect(view.text("output")).toBe("/machines/m2|m2");

    await page.push("/");
    await settle();
    expect(view.text("output")).toBe("/|-");
    view.dispose();
  });

  it("report a navigation while the route's chunks load", async () => {
    const { fetch } = versionedFetch();
    const chunks = gate();
    const page = createMemoryHistory(["/"]);
    const view = mount(page, fetch, () => chunks.promise);
    await settle();
    expect(captured.navigation?.state()).toBe("idle");
    expect(captured.navigation?.target()).toBeUndefined();

    void page.push("/machines/m1");
    await settle();
    expect(captured.navigation?.state()).toBe("loading");
    expect(captured.navigation?.target()?.pathname).toBe("/machines/m1");
    expect(view.text("output")).toBe("/|-");

    chunks.release();
    await settle();
    expect(captured.navigation?.state()).toBe("idle");
    expect(captured.navigation?.target()).toBeUndefined();
    expect(view.text("p.machine")).toBe("m1.1");
    view.dispose();
  });
});

describe("revalidation", () => {
  it("reloads the data on screen, keeping it until the new data comes in", async () => {
    const { fetch, state } = versionedFetch();
    const page = createMemoryHistory(["/machines/m1"]);
    const view = mount(page, fetch);
    await settle();
    expect(view.text("p.machine")).toBe("m1.1");

    const response = gate();
    state.hold = response.promise;
    const done = captured.revalidator?.revalidate();
    await settle();
    expect(captured.revalidator?.state()).toBe("loading");
    // A revalidation isn't a navigation.
    expect(captured.navigation?.state()).toBe("idle");
    expect(view.text("p.machine")).toBe("m1.1");

    state.hold = undefined;
    response.release();
    await done;
    await settle();
    expect(captured.revalidator?.state()).toBe("idle");
    expect(view.text("p.machine")).toBe("m1.2");
    view.dispose();
  });

  it("reloads only the views on the path it names and drops cached copies", async () => {
    const { fetch } = versionedFetch();
    const page = createMemoryHistory(["/machines/m1"]);
    const view = mount(page, fetch);
    await settle();
    await captured.router?.preload("/machines/[id]", { params: { id: "m2" } });
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);

    await captured.router?.revalidate("/machines/m2");
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(view.text("p.machine")).toBe("m1.1");

    await captured.router?.revalidate("/machines/m1");
    await settle();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(view.text("p.machine")).toBe("m1.2");

    // The preloaded copy of m2 is gone, so visiting it loads it again.
    await page.push("/machines/m2");
    await settle();
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(view.text("p.machine")).toBe("m2.2");
    view.dispose();
  });

  it("follows a redirect frame when the session expired", async () => {
    const { fetch, state } = versionedFetch();
    const page = createMemoryHistory(["/machines/m1"]);
    const view = mount(page, fetch);
    await settle();
    expect(view.text("p.machine")).toBe("m1.1");

    state.expired = true;
    await captured.revalidator?.revalidate();
    await settle();
    expect(page.location().pathname).toBe("/login");
    expect(view.text("output")).toBe("/login|-");
    expect(captured.revalidator?.state()).toBe("idle");
    view.dispose();
  });
});

/** Answers `/admin` with a 403 status frame and every other path with no data. */
async function forbidAdmin(url: string): Promise<Response> {
  const path = new URL(url, "http://x").searchParams.get("path");
  return ndjson(path === "/admin" ? [{ type: "match", buildId: "", route: "/admin", params: {} }, { type: "status", status: 403 }] : [{ type: "done" }]);
}

describe("route meta hooks", () => {
  // A layout that draws one frame around every page from the page's meta.
  const frame = {
    route: defineRoute({ meta: { frame: { title: "Account", width: "md" } } }),
    default: (props: { readonly children: JSX.Element }) => {
      const meta = useRouteMeta();
      const matches = useRouteMatches();
      return [
        el("h2", {
          get children() {
            return `${meta().frame?.title ?? "-"}|${meta().frame?.width ?? "-"}`;
          },
        }),
        el("small", {
          get children() {
            return matches()
              .map((match) => `${match.kind}:${match.id}`)
              .join(",");
          },
        }),
        props.children,
      ];
    },
  };
  const signIn = { route: defineRoute({ meta: { frame: { title: "Sign in" } } }), default: () => el("p", { children: "sign in" }) };
  const plain = { default: () => el("p", { children: "plain" }) };
  const reset = { route: defineRoute({ meta: { frame: { title: "Reset", width: "sm" } } }), default: () => el("p", { children: "reset" }) };

  function mountFrame(page: RouterHistory, options: { readonly slow?: Promise<void>; readonly fetch?: (url: string) => Promise<Response> } = {}) {
    const { slow } = options;
    const table: readonly ClientRoute[] = [
      { id: "/login", path: "/login", layouts: [frame], layoutIds: ["src/routes/(auth)/layout.tsx"], page: signIn },
      { id: "/welcome", path: "/welcome", layouts: [frame], layoutIds: ["src/routes/(auth)/layout.tsx"], page: plain },
      {
        id: "/reset",
        path: "/reset",
        layouts: [frame],
        layoutIds: ["src/routes/(auth)/layout.tsx"],
        page: slow === undefined ? reset : async () => slow.then(() => reset),
      },
      { id: "/admin", path: "/admin", layouts: [frame], page: plain },
    ];
    const container = document.createElement("div");
    document.body.append(container);
    const fetch = options.fetch ?? (async () => ndjson([{ type: "done" }]));
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes: table,
          cache: createSharedDataCache({ fetch }),
          get children() {
            return createComponent(RouterView, { history: page });
          },
        }),
      container,
    );
    return {
      text: (selector: string): string => container.querySelector(selector)?.textContent ?? "",
      dispose: () => {
        dispose();
        container.remove();
      },
    };
  }

  it("give a layout the page's meta on top of its own, and follow navigation", async () => {
    const page = createMemoryHistory(["/login"]);
    const view = mountFrame(page);
    await settle();
    // The page's frame replaces the layout's whole, as routes.json merges it.
    expect(view.text("h2")).toBe("Sign in|-");
    expect(view.text("small")).toBe("layout:src/routes/(auth)/layout.tsx,page:/login");

    await page.push("/welcome");
    await settle();
    expect(view.text("h2")).toBe("Account|md");
    expect(view.text("small")).toBe("layout:src/routes/(auth)/layout.tsx,page:/welcome");
    view.dispose();
  });

  it("keep the shown route's meta until a lazy page's chunk loads", async () => {
    const chunk = gate();
    const page = createMemoryHistory(["/login"]);
    const view = mountFrame(page, { slow: chunk.promise });
    await settle();

    void page.push("/reset");
    await settle();
    expect(view.text("h2")).toBe("Sign in|-");

    chunk.release();
    await settle();
    expect(view.text("h2")).toBe("Reset|sm");
    expect(view.text("p")).toBe("reset");
    view.dispose();
  });

  it("leave the page out while a status shows in its place", async () => {
    const page = createMemoryHistory(["/login"]);
    const view = mountFrame(page, { fetch: forbidAdmin });
    await settle();
    expect(view.text("h2")).toBe("Sign in|-");

    await page.push("/admin");
    await settle();
    expect(view.text("p[role=alert]")).toBe("The server answered 403.");
    // No layoutIds on this route, so the layout's id is its index.
    expect(view.text("small")).toBe("layout:layout:0");
    expect(view.text("h2")).toBe("Account|md");
    view.dispose();
  });
});
