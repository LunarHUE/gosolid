// @vitest-environment jsdom
// The trailing-slash policy in links, navigation, histories and the data cache.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildHref, call, param } from "./index.js";
import {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  Link,
  RouterProvider,
  RouterView,
  useNavigate,
  useRouter,
  type ClientRoute,
  type Router,
  type RouterHistory,
  type TrailingSlash,
} from "./router.js";
import { applyTrailingSlash } from "./trailing-slash.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, props: Record<string, unknown>): JSX.Element => createComponent(Tag, merge({ component }, props));

let router: Router | undefined;
let navigate: ReturnType<typeof useNavigate> | undefined;

function Home(): JSX.Element {
  router = useRouter();
  navigate = useNavigate();
  return [
    createComponent(Link<"/machines/[id]">, { to: "/machines/[id]", params: { id: "m1" }, search: { tab: "logs" }, hash: "top", class: "machine" }),
    createComponent(Link<".">, { to: ".", search: { page: 2 }, class: "here" }),
  ];
}

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/", page: { default: Home } },
  { id: "/home", path: "/home", page: { default: Home } },
  { id: "/machines/[id]", path: "/machines/{id}", page: { default: Home, route: { data: { summary: call("machine.get", { id: param("id") }) } } } },
  { id: "/files/[...path]", path: "/files/{path...}", page: { default: () => tag("p", { children: "file" }) } },
];

const disposers: (() => void)[] = [];

/** Mounts a page view. `redirects` maps a `/_data` path to where the middleware sends it. */
function mount(history: RouterHistory, trailingSlash?: TrailingSlash, redirects: { readonly [path: string]: string } = {}) {
  const paths: string[] = [];
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    paths.push(path);
    const location = redirects[path];
    const lines = location !== undefined ? [{ type: "redirect", location }] : [{ type: "data", key: "summary", ok: true, data: { id: "m1" } }, { type: "done" }];
    return Promise.resolve(new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join("")));
  });
  const container = document.createElement("div");
  document.body.append(container);
  const cache = createSharedDataCache({ fetch });
  disposers.push(
    render(
      () =>
        createComponent(RouterProvider, {
          routes,
          cache,
          history,
          trailingSlash,
          get children() {
            return createComponent(RouterView, {});
          },
        }),
      container,
    ),
  );
  flush();
  const link = (name: string): HTMLAnchorElement => {
    const found = container.querySelector<HTMLAnchorElement>(`a.${name}`);
    if (found === null) throw new Error(`no link ${name}`);
    return found;
  };
  return { paths, cache, link };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  Reflect.deleteProperty(globalThis, "_$HY");
  applyTrailingSlash([], "redirect");
});

describe.each([
  { policy: "redirect", machine: "/machines/m1", home: "/home", pushed: "/files/a" },
  { policy: "always", machine: "/machines/m1/", home: "/home/", pushed: "/files/a/" },
  { policy: "preserve", machine: "/machines/m1", home: "/home/", pushed: "/files/a/" },
] as const)("the $policy policy", ({ policy, machine, home, pushed }) => {
  it("shapes href(), links and navigation, and loads one data path for each", async () => {
    const history = createMemoryHistory([home]);
    const { paths, link } = mount(history, policy);
    expect(buildHref("/machines/[id]", { params: { id: "m1" }, search: { q: "/x" }, hash: "h" })).toBe(`${machine}?q=%2Fx#h`);
    expect(buildHref("/")).toBe("/");
    expect(link("machine").getAttribute("href")).toBe(`${machine}?tab=logs#top`);
    expect(link("here").getAttribute("href")).toBe(`${home}?page=2`);

    await router?.preload("/machines/[id]", { params: { id: "m1" } });
    link("machine").click();
    await settle();
    expect(history.location()).toMatchObject({ pathname: machine, search: "?tab=logs", hash: "#top" });
    // The click used what preload() loaded.
    expect(paths).toEqual([home, machine]);

    await navigate?.(".", { search: { page: 3 } });
    expect(history.location()).toMatchObject({ pathname: machine, search: "?page=3" });
  });

  it("holds for paths pushed onto a history by hand", async () => {
    mount(createMemoryHistory(["/"]), policy);
    const memory = createMemoryHistory(["/"]);
    await memory.push("/files/a/?q=/x/#top");
    expect(memory.location()).toMatchObject({ pathname: pushed, search: "?q=/x/", hash: "#top" });
    await memory.push("/nowhere/");
    expect(memory.location().pathname).toBe("/nowhere/");
    await memory.push("/nowhere");
    expect(memory.location().pathname).toBe("/nowhere");

    const browser = createBrowserHistory();
    disposers.push(() => browser.dispose());
    await browser.push("/files/a/?q=/x/#top");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(`${pushed}?q=/x/#top`);

    const drawer = createQueryViewHistory(memory, "p");
    expect(drawer.href("/files/a/")).toBe(`/nowhere?p=${pushed}`);
  });
});

describe("the trailing-slash policy", () => {
  it.each(["redirect", "always", "preserve"] as const)("under %s keeps the spelling of a path a navigation stays on", async (policy) => {
    // Go serves the other spelling when a redirect or rewrite rule needs it.
    const at = policy === "always" ? "/home" : "/home/";
    const history = createMemoryHistory([at]);
    mount(history, policy);
    await history.push("?page=2");
    await history.push("#top");
    expect(history.location()).toMatchObject({ pathname: at, search: "?page=2", hash: "#top" });
  });

  it("takes both spellings of a path to revalidate", async () => {
    const { paths, cache } = mount(createMemoryHistory(["/machines/m1/"]), "preserve");
    await settle();
    cache.prefetch("/machines/m1");
    await settle();
    // Middleware sees the path as asked for, so each spelling loads its own data.
    expect(paths).toEqual(["/machines/m1/", "/machines/m1"]);
    await router?.revalidate("/machines/m1");
    expect(paths).toEqual(["/machines/m1/", "/machines/m1", "/machines/m1/"]);
    expect(cache.has("/machines/m1")).toBe(false);
  });

  it("comes from the page the server rendered", () => {
    Object.assign(globalThis, { _$HY: { r: { "gosolid:trailing-slash": "always" } } });
    const { link } = mount(createMemoryHistory(["/home/"]));
    expect(link("machine").getAttribute("href")).toBe("/machines/m1/?tab=logs#top");
  });

  it("follows a redirect frame to the canonical path", async () => {
    const history = createMemoryHistory(["/"]);
    const { paths } = mount(history, "always", { "/machines/m1/": "/home?next=/x" });
    await settle();
    await history.push("/machines/m1");
    await settle();
    expect(history.location()).toMatchObject({ pathname: "/home/", search: "?next=/x" });
    expect(paths).toEqual(["/", "/machines/m1/", "/home/"]);
  });
});
