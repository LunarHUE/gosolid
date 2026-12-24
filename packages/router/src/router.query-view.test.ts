// @vitest-environment jsdom
// A named view over createQueryViewHistory: it stays mounted while closed,
// <Link view> and navigate({ view }) open and move it, and Back closes it.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  Link,
  RouterProvider,
  RouterView,
  useBeforeLeave,
  useNavigate,
  type BeforeLeaveListener,
  type ClientRoute,
  type RouterHistory,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

/** A fetch that answers every `/_data` path with an empty route and records which it was asked for. */
function fakeFetch() {
  const paths: string[] = [];
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    paths.push(new URL(url, "http://x").searchParams.get("path") ?? "");
    const lines = [{ type: "match", buildId: "b1", route: "/", params: {} }, { type: "done" }];
    return Promise.resolve(new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
  });
  return { fetch, paths };
}

const guard = { listener: vi.fn<BeforeLeaveListener>(() => undefined) };

function Home(): JSX.Element {
  const navigate = useNavigate();
  return el("div", {
    get children() {
      return [
        "home",
        createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: "m1" }, view: "secondary", class: "open-m1", children: "m1" }),
        el("button", {
          class: "open-m2",
          onClick: () => void navigate("/machines/[id]", { params: { id: "m2" }, view: "secondary" }),
          children: "m2",
        }),
        el("button", {
          class: "logs",
          onClick: () => void navigate(".", { search: (prev) => ({ ...prev, tab: "logs" }), view: "secondary" }),
          children: "logs",
        }),
      ];
    },
  });
}

function Machine(props: { readonly params: { readonly id: string } }): JSX.Element {
  useBeforeLeave((event) => guard.listener(event));
  return el("p", {
    get children() {
      return [
        `machine ${props.params.id}`,
        createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: "m3" }, class: "to-m3", children: "m3" }),
      ];
    },
  });
}

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: { default: Home } },
  { id: "/list", path: "/list", page: { default: Home } },
  { id: "/machines/[id]", path: "/machines/{id}", page: { default: Machine } },
];

function mount(parent: RouterHistory) {
  const { fetch, paths } = fakeFetch();
  let time = 0;
  const drawer = createQueryViewHistory(parent, "p");
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        history: parent,
        cache: createSharedDataCache({ fetch, now: () => time }),
        get children() {
          return [
            el("section", { id: "page", children: createComponent(RouterView, {}) }),
            el("section", { id: "drawer", children: createComponent(RouterView, { name: "secondary", history: drawer, skipLayout: true }) }),
          ];
        },
      }),
    container,
  );
  return {
    drawer,
    paths,
    wait: (ms: number) => (time += ms),
    text: (id: string): string => container.querySelector(`#${id}`)?.textContent ?? "",
    find: (selector: string) => container.querySelector(selector),
    click: (selector: string): void => {
      container.querySelector(selector)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    },
    dispose: () => {
      dispose();
      drawer.dispose();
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

describe("a RouterView over createQueryViewHistory", () => {
  it("renders nothing and loads nothing while closed", async () => {
    const view = mount(createMemoryHistory(["/list?q=1"]));
    await settle();
    expect(view.text("page")).toContain("home");
    expect(view.text("drawer")).toBe("");
    expect(view.paths).toEqual(["/list"]);
    view.dispose();
  });

  it("opens from a <Link view>, keeping the page's params, and closes again", async () => {
    const parent = createMemoryHistory(["/list?q=1"]);
    const view = mount(parent);
    await settle();
    expect(view.find("a.open-m1")?.getAttribute("href")).toBe("/machines/m1");
    expect(view.find("a.open-m1")?.hasAttribute("data-active")).toBe(false);

    view.click("a.open-m1");
    await settle();
    expect(hrefOf(parent)).toBe("/list?q=1&p=/machines/m1");
    expect(view.text("page")).toContain("home");
    expect(view.text("drawer")).toBe("machine m1m3");
    expect(view.find("a.open-m1")?.hasAttribute("data-active")).toBe(true);

    expect(await view.drawer.close()).toBe(true);
    await settle();
    expect(hrefOf(parent)).toBe("/list?q=1");
    expect(view.text("drawer")).toBe("");
    // The drawer's last path is still its location, but the link isn't active.
    expect(view.find("a.open-m1")?.hasAttribute("data-active")).toBe(false);
    view.dispose();
  });

  it("moves with links inside it and navigate({ view }), and Back and Forward follow", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = mount(parent);
    await settle();

    view.click("button.open-m2");
    await settle();
    expect(view.text("drawer")).toBe("machine m2m3");

    // A link inside the drawer moves the nearest view: the drawer.
    view.click("#drawer a.to-m3");
    await settle();
    expect(hrefOf(parent)).toBe("/list?p=/machines/m3");
    expect(view.text("drawer")).toBe("machine m3m3");

    view.click("button.logs");
    await settle();
    expect(hrefOf(parent)).toBe("/list?p=/machines/m3%3Ftab%3Dlogs");

    parent.go(-2);
    await settle();
    expect(view.text("drawer")).toBe("machine m2m3");
    parent.go(-1);
    await settle();
    expect(view.text("drawer")).toBe("");
    parent.go(1);
    await settle();
    expect(view.text("drawer")).toBe("machine m2m3");
    view.dispose();
  });

  it("opens on start from the param", async () => {
    const view = mount(createMemoryHistory(["/list?p=/machines/m1"]));
    await settle();
    expect(view.text("drawer")).toBe("machine m1m3");
    expect(view.paths).toEqual(["/list", "/machines/m1"]);
    view.dispose();
  });

  it("doesn't reload the drawer when only the page moves", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const view = mount(parent);
    await settle();
    await parent.push("/?p=/machines/m1");
    await settle();
    expect(view.text("drawer")).toBe("machine m1m3");
    expect(view.paths).toEqual(["/list", "/machines/m1", "/"]);
    view.dispose();
  });

  it.each([
    [9_999, []],
    [10_000, ["/list", "/machines/m1"]],
  ])("keeps the page and the drawer for the ttl after they leave, not longer (%i ms)", async (elapsed, loaded) => {
    const parent = createMemoryHistory(["/list"]);
    const view = mount(parent);
    await settle();
    for (let i = 0; i < 2; i += 1) {
      view.click("a.open-m1");
      await settle();
      await view.drawer.close();
      await settle();
    }
    await parent.push("/");
    await settle();
    expect(view.paths).toEqual(["/list", "/machines/m1", "/"]);
    view.wait(elapsed);
    await parent.push("/list?p=/machines/m1");
    await settle();
    expect(view.paths.slice(3)).toEqual(loaded);
    view.dispose();
  });

  it("runs the drawer page's useBeforeLeave when the drawer closes or moves, not when the page moves", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const view = mount(parent);
    await settle();
    guard.listener.mockImplementation((event) => event.preventDefault());

    expect(await parent.push("/?p=/machines/m1")).toBe(true);
    expect(guard.listener).not.toHaveBeenCalled();
    expect(await view.drawer.close()).toBe(false);
    view.click("#drawer a.to-m3");
    await settle();
    expect(guard.listener).toHaveBeenCalledTimes(2);
    expect(view.text("drawer")).toBe("machine m1m3");

    guard.listener.mockImplementation(() => undefined);
    expect(await view.drawer.close()).toBe(true);
    await settle();
    expect(view.text("drawer")).toBe("");
    view.dispose();
  });
});
