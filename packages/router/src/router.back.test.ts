// @vitest-environment jsdom
// navigate.back(): real Back in the view while it knows the entry before, and
// a replace with the call's, the page's or a layout's destination otherwise.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import * as v from "valibot";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineRoute } from "./index.js";
import {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useBeforeLeave,
  useNavigate,
  type BeforeLeaveListener,
  type ClientRoute,
  type Navigate,
  type RouteModule,
  type RouterHistory,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

const guard = { listener: vi.fn<BeforeLeaveListener>(() => undefined) };
/** The `navigate` of each view, by what its page last made. */
const navigates: { page?: Navigate; drawer?: Navigate } = {};

const page = (name: string, route?: RouteModule["route"]): RouteModule => ({
  default: () => {
    const navigate = useNavigate();
    navigates[name === "home" ? "page" : "drawer"] = navigate;
    useBeforeLeave((event) => guard.listener(event));
    return el("p", {
      get children() {
        return [name, el("i", { get children() { return navigate.canGoBack() ? " can" : " cannot"; } })];
      },
    });
  },
  ...(route === undefined ? {} : { route }),
});

const layout = (route: RouteModule["route"]): RouteModule => ({
  default: (props: { readonly children?: JSX.Element }) => el("div", { get children() { return props.children; } }),
  ...(route === undefined ? {} : { route }),
});

const outer = layout(defineRoute({ back: "/" }));
const inner = layout(defineRoute({ back: ({ params }) => ({ to: "/machines/[id]", params: { id: params.id } }) }));
const undecided = layout(defineRoute({ back: () => undefined }));

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: page("home") },
  { id: "/list", path: "/list", page: page("home") },
  { id: "/machines/[id]", path: "/machines/{id}", page: page("machine") },
  {
    id: "/machines/[id]/edit",
    path: "/machines/{id}/edit",
    page: page("edit", defineRoute({
      search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
      back: ({ params, search }) => ({ to: "/machines/[id]", params: { id: params.id }, search: { tab: search.tab } }),
    })),
    layouts: [outer],
  },
  { id: "/machines/[id]/disks", path: "/machines/{id}/disks", page: page("disks"), layouts: [outer, inner, undecided] },
  { id: "/machines/[id]/logs", path: "/machines/{id}/logs", page: page("logs"), layouts: [outer] },
];

function mount(parent: RouterHistory) {
  const fetch = vi.fn<(url: string) => Promise<Response>>(() => {
    const lines = [{ type: "match", buildId: "b1", route: "/", params: {} }, { type: "done" }];
    return Promise.resolve(new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
  });
  const drawer = createQueryViewHistory(parent, "p");
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        history: parent,
        cache: createSharedDataCache({ fetch }),
        get children() {
          return [
            el("section", { id: "page", children: createComponent(RouterView, {}) }),
            el("section", { id: "drawer", children: createComponent(RouterView, { name: "drawer", history: drawer }) }),
          ];
        },
      }),
    container,
  );
  return {
    drawer,
    text: (id: string): string => container.querySelector(`#${id}`)?.textContent ?? "",
    dispose: () => {
      dispose();
      drawer.dispose();
      parent.dispose();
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

const hrefOf = (history: RouterHistory): string => {
  const { pathname, search, hash } = history.location();
  return pathname + search + hash;
};

describe("navigate.back", () => {
  let app: ReturnType<typeof mount> | undefined;

  async function open(parent: RouterHistory) {
    app = mount(parent);
    await settle();
    return app;
  }

  beforeEach(() => {
    guard.listener = vi.fn<BeforeLeaveListener>(() => undefined);
    delete navigates.page;
    delete navigates.drawer;
  });

  afterEach(() => {
    app?.dispose();
    app = undefined;
  });

  it("replaces a drawer loaded directly with the page's own back, keeping the page's URL and state", async () => {
    window.history.replaceState({ __idx: 4, usr: { from: "mail" } }, "", "/list?q=a+b&p=/machines/m%25201/edit%3Ftab%3Dlogs#top");
    const parent = createBrowserHistory();
    const { drawer, text } = await open(parent);
    expect(text("drawer")).toBe("edit cannot");

    await expect(navigates.drawer?.back()).resolves.toBe(true);
    await settle();
    expect(drawer.path()).toBe("/machines/m%201?tab=logs");
    expect(hrefOf(parent)).toBe("/list?q=a+b&p=/machines/m%25201%3Ftab%3Dlogs#top");
    expect(parent.location()).toMatchObject({ idx: 4, state: { from: "mail" } });
    expect(text("page")).toBe("home cannot");
    expect(text("drawer")).toBe("machine cannot");
  });

  it("goes back in the history when the entry before is the view's", async () => {
    const parent = createMemoryHistory(["/list"]);
    const { drawer, text } = await open(parent);
    await drawer.push("/machines/m9");
    await settle();
    expect(text("drawer")).toBe("machine cannot");
    await drawer.push("/machines/m1/edit");
    await settle();
    expect(text("drawer")).toBe("edit can");

    const go = vi.spyOn(parent, "go");
    await expect(navigates.drawer?.back("/")).resolves.toBe(true);
    await settle();
    expect(go).toHaveBeenCalledExactlyOnceWith(-1);
    expect(drawer.path()).toBe("/machines/m9");
    expect(text("drawer")).toBe("machine cannot");
  });

  it("doesn't fall back when a guard blocks Back, at once or later", async () => {
    const parent = createMemoryHistory(["/list"]);
    const { drawer } = await open(parent);
    await drawer.push("/machines/m9");
    await drawer.push("/machines/m1/edit");
    await settle();
    const replace = vi.spyOn(parent, "replace");
    for (const listener of [
      vi.fn<BeforeLeaveListener>((event) => event.preventDefault()),
      vi.fn<BeforeLeaveListener>(async (event) => {
        await Promise.resolve();
        return event.preventDefault();
      }),
    ]) {
      guard.listener = listener;
      await navigates.drawer?.back("/");
      await settle();
      expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "pop", delta: -1 }));
      expect(drawer.path()).toBe("/machines/m1/edit");
    }
    expect(replace).not.toHaveBeenCalled();
  });

  it("asks the guards before a fallback", async () => {
    const { drawer } = await open(createMemoryHistory(["/list?p=/machines/m1/edit"]));
    guard.listener = vi.fn<BeforeLeaveListener>((event) => event.preventDefault());
    await expect(navigates.drawer?.back()).resolves.toBe(false);
    expect(guard.listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: "replace" }));
    expect(drawer.path()).toBe("/machines/m1/edit");
  });

  it("prefers the call's destination to the route's", async () => {
    const { drawer } = await open(createMemoryHistory(["/list?p=/machines/m1/edit%3Ftab%3Dlogs"]));
    await expect(navigates.drawer?.back({ to: ".", search: {} })).resolves.toBe(true);
    expect(drawer.path()).toBe("/machines/m1/edit");
    await expect(navigates.drawer?.back({ to: "/machines/[id]", params: { id: "m2" } })).resolves.toBe(true);
    expect(drawer.path()).toBe("/machines/m2");
  });

  it.each([
    ["the nearest layout that gives one", "/machines/m1/disks", "/machines/m1"],
    ["an outer layout", "/machines/m1/logs", "/"],
  ])("takes %s when the page has none", async (_, from, to) => {
    const { drawer } = await open(createMemoryHistory([`/list?p=${from}`]));
    await expect(navigates.drawer?.back()).resolves.toBe(true);
    expect(drawer.path()).toBe(to);
  });

  it("stays without a destination, and doesn't open a closed view", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const { drawer } = await open(parent);
    await expect(navigates.drawer?.back()).resolves.toBe(false);
    expect(hrefOf(parent)).toBe("/list?p=/machines/m1");
    await drawer.close();
    await settle();
    await expect(navigates.drawer?.back("/")).resolves.toBe(false);
    expect(hrefOf(parent)).toBe("/list");
  });

  it("follows the page moving under an open drawer", async () => {
    const parent = createMemoryHistory(["/list"]);
    const { drawer, text } = await open(parent);
    await drawer.push("/machines/m1");
    await drawer.push("/machines/m1/edit");
    await settle();
    expect(text("drawer")).toBe("edit can");
    await parent.push("/?p=/machines/m1/edit");
    await settle();
    expect(text("drawer")).toBe("edit cannot");
    await navigates.drawer?.back();
    await settle();
    expect(hrefOf(parent)).toBe("/?p=/machines/m1%3Ftab%3Doverview");
  });

  it("works on ordinary page history, without the state of the entry it replaces", async () => {
    window.history.replaceState({ __idx: 2, usr: "draft" }, "", "/list");
    const parent = createBrowserHistory();
    const { text } = await open(parent);
    expect(text("page")).toBe("home cannot");
    await expect(navigates.page?.back()).resolves.toBe(false);
    await expect(navigates.page?.back("/")).resolves.toBe(true);
    expect(parent.location()).toMatchObject({ pathname: "/", idx: 2, state: undefined });

    await navigates.page?.("/", { hash: "next" });
    await settle();
    expect(text("page")).toBe("home can");
    const popped = new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
    await navigates.page?.back();
    await popped;
    expect(hrefOf(parent)).toBe("/");
    expect(navigates.page?.canGoBack()).toBe(false);
  });

  it("takes a history without canGoBack to know no entry before", async () => {
    const own: RouterHistory = { ...createMemoryHistory(["/list", "/list?q=1"]) };
    delete own.canGoBack;
    await open(own);
    expect(navigates.page?.canGoBack()).toBe(false);
    await expect(navigates.page?.back("/")).resolves.toBe(true);
    expect(own.location()).toMatchObject({ pathname: "/", idx: 1 });
  });
});
