// @vitest-environment jsdom
// A server render's middleware sees the whole query, and /_data only gets the
// params a loader reads. What the server answered for one query must not show
// for another.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cap, defineRoute, param, query, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  usePreload,
  useRevalidator,
  type ClientRoute,
  type Preload,
  type Revalidator,
  type RouteModule,
  type SharedDataCacheOptions,
} from "./router.js";

declare module "./index.js" {
  interface ServerCapabilities {
    readonly "org.get": { readonly input: Record<string, never>; readonly output: string };
    readonly "rows.list": { readonly input: { readonly q: string }; readonly output: string };
  }
  interface ServerMiddleware {
    readonly tenant: { readonly rule: Record<string, never>; readonly context: string };
  }
}

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

interface Props {
  readonly context: { readonly tenant?: string };
  readonly data: { readonly org?: DataRead<string>; readonly rows?: DataRead<string> };
  readonly children?: JSX.Element;
}

const captured: { preload?: Preload; revalidator?: Revalidator } = {};
const seen: string[] = [];

function Layout(props: Props): JSX.Element {
  captured.preload = usePreload();
  captured.revalidator = useRevalidator();
  return [
    el("h2", {
      get children() {
        const text = `${props.data.org?.data() ?? "-"}, ${props.context.tenant ?? "-"}`;
        seen.push(text);
        return text;
      },
    }),
    props.children,
  ];
}

function Rows(props: Props): JSX.Element {
  return el("h1", {
    get children() {
      const text = `${props.data.rows?.data() ?? "-"}, ${props.context.tenant ?? "-"}`;
      seen.push(text);
      return text;
    },
  });
}

const layoutData = { org: cap("org.get", {}) };
const rowsData = { rows: cap("rows.list", { q: query("q") }) };

function table(meta: boolean): readonly ClientRoute[] {
  const layout: RouteModule = { default: Layout, route: defineRoute({ ...(meta ? { meta: { tenant: {} } } : {}), data: layoutData }) };
  const layouts = [layout];
  const layoutIds = ["src/routes/layout.tsx"];
  return [
    { id: "/home", path: "/home", layouts, layoutIds, page: { default: () => el("h1", { children: "home" }) } },
    { id: "/rows", path: "/rows", layouts, layoutIds, page: { default: Rows, route: defineRoute({ data: rowsData }) } },
    { id: "/orgs/[id]", path: "/orgs/{id}", layouts, layoutIds, page: { default: Rows, route: defineRoute({ data: { rows: cap("rows.list", { q: param("id") }) } }) } },
  ];
}

type Answer = "data" | "forbidden" | "offline";

interface Options {
  readonly key?: string;
  readonly meta?: boolean;
  readonly drawer?: string;
  readonly routes?: readonly ClientRoute[];
  /** What Go said of the route's meta. Left out, as by an older server, it said nothing. */
  readonly clientMetaOnly?: boolean;
  /** The context the server rendered with, empty when no middleware sends one. */
  readonly context?: { readonly tenant?: string };
  /** Further data the server left, by path. */
  readonly more?: { readonly [path: string]: Record<string, string> };
  /** The path the server names for a view's path and whole query. */
  readonly paths?: { readonly [whole: string]: string };
  readonly cache?: SharedDataCacheOptions;
}

/** Shows `url` with what the server rendered for tenant A, as hydration finds it. */
function open(url: string, { key = "/rows?q=1", meta = true, drawer, routes, clientMetaOnly, context = { tenant: "A" }, more = {}, paths = {}, cache }: Options = {}) {
  Reflect.set(globalThis, "_$HY", {
    r: {
      "gosolid:context": context,
      [`gosolid:data:${key}`]: { values: { "$layout[0].org": "org of A", rows: "rows of A" }, ...(clientMetaOnly === undefined ? {} : { clientMetaOnly }) },
      ...Object.fromEntries(Object.entries(more).map(([path, values]) => [`gosolid:data:${path}`, { values }])),
      ...Object.fromEntries(Object.entries(paths).map(([whole, path]) => [`gosolid:path:${whole}`, path])),
    },
  });
  const requests: string[] = [];
  const state: { answer: Answer } = { answer: "data" };
  const fetch = vi.fn<(url: string) => Promise<Response>>((asked) => {
    const params = new URL(asked, "http://x").searchParams;
    requests.push((params.get("path") ?? "") + (params.has("skip") ? ` skip ${params.get("skip")}` : ""));
    if (state.answer === "offline") return Promise.reject(new Error("offline"));
    const frames =
      state.answer === "forbidden"
        ? [{ type: "status", status: 403 }]
        : [
            { type: "context", context: { tenant: "nobody" } },
            ...(params.has("skip") ? [] : [{ type: "data", key: "$layout[0].org", ok: true, data: "org of nobody" }]),
            { type: "data", key: "rows", ok: true, data: "rows of nobody" },
            { type: "done" },
          ];
    return Promise.resolve(new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
  });
  const history = createMemoryHistory([url]);
  const container = document.createElement("div");
  document.body.append(container);
  const drawerHistory = createMemoryHistory([drawer ?? "/none"]);
  dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes: routes ?? table(meta),
        cache: createSharedDataCache({ ...cache, fetch }),
        history,
        get children() {
          return [createComponent(RouterView, {}), drawer === undefined ? null : el("aside", { get children() {
            return createComponent(RouterView, { name: "drawer", history: drawerHistory });
          } })];
        },
      }),
    container,
  );
  flush();
  const text = (): string[] => [...container.querySelectorAll("h1, h2, p")].map((node) => node.textContent);
  const visit = async (to: string): Promise<void> => {
    seen.length = 0;
    await history.push(to);
    await settle();
  };
  return { requests, state, history, drawerHistory, text, visit };
}

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
  Reflect.deleteProperty(globalThis, "_$HY");
  seen.length = 0;
});

const ofA = ["org of A, A", "rows of A, A"];
const ofNobody = ["org of nobody, nobody", "rows of nobody, nobody"];
const seenA = (): string[] => seen.filter((text) => /\bA\b/.test(text));

describe("a page the server rendered for a query with a param no loader reads", () => {
  it("loads its own data and context for another value of that param", async () => {
    const { requests, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    expect(text()).toEqual(ofA);
    expect(requests).toEqual([]);

    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(ofNobody);
    expect(requests).toEqual(["/rows?q=1"]);

    // Loaded from /_data, whose middleware never sees the param, so any value may share it.
    await visit("/rows?q=1&tenant=c");
    await visit("/rows?q=1");
    expect(text()).toEqual(ofNobody);
    expect(requests).toHaveLength(1);
  });

  it("does so after the view left and came back, and through history", async () => {
    const { requests, history, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    await visit("/home");
    // The layout's data was the server's for tenant A too.
    expect(requests).toEqual(["/home"]);
    expect(text()).toEqual(["org of nobody, nobody", "home"]);
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(ofNobody);
    expect(requests).toEqual(["/home", "/rows?q=1 skip 0"]);

    // The server's answer is still right for its own query.
    history.go(-2);
    await settle();
    expect(text()).toEqual(ofA);
    history.go(2);
    await settle();
    expect(text()).toEqual(ofNobody);
    expect(requests).toHaveLength(2);
  });

  it("keeps the server's data for the same query, spelled another way or with a hash", async () => {
    const { requests, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    await visit("/rows?tenant=a&q=1");
    await visit("/rows?q=1&tenant=a#top");
    expect(text()).toEqual(ofA);
    expect(requests).toEqual([]);
  });

  it("preloads another query on its own, and leaves the page's data alone", async () => {
    const { requests, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    // This fixture uses a route outside the shared test registry.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    await (captured.preload as unknown as (route: string, options: object) => Promise<void>)("/rows", { search: { q: "1", tenant: "b" } });
    await settle();
    expect(requests).toEqual(["/rows?q=1"]);
    await visit("/rows?q=1&tenant=a#top");
    expect(text()).toEqual(ofA);
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(ofNobody);
    expect(seenA()).toEqual([]);
    expect(requests).toHaveLength(1);
  });

  it("asks for the layout's data on a sibling route", async () => {
    const { requests, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    await visit("/orgs/x?tenant=b");
    expect(requests).toEqual(["/orgs/x"]);
    expect(text()).toEqual(ofNobody);
    expect(seenA()).toEqual([]);
  });

  it("shows neither while the new query's data loads after a revalidation", async () => {
    const { text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    void captured.revalidator?.revalidate();
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(ofNobody);
    expect(seenA()).toEqual([]);
  });

  it("shows a status without the layouts of the other query", async () => {
    const { state, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    state.answer = "forbidden";
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(["The server answered 403."]);
    await visit("/rows?q=1&tenant=a");
    expect(text()).toEqual(ofA);
  });

  it("shows a failed load without the other query's context", async () => {
    const { state, text, visit } = open("/rows?q=1&tenant=a");
    await settle();
    state.answer = "offline";
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(["Something went wrong."]);
    expect(seenA()).toEqual([]);
  });

  it("gives a view beside the page nothing of the other query", async () => {
    const { requests, text } = open("/rows?q=1&tenant=a", { drawer: "/rows?q=1&tenant=b" });
    await settle();
    expect(text()).toEqual([...ofA, ...ofNobody]);
    expect(requests).toEqual(["/rows?q=1"]);
  });
});

describe("a view beside the page, whose middleware saw the page's query", () => {
  const home = { "$layout[0].org": "org of A" };
  const beside = { key: "/rows?q=1", drawer: "/rows?q=1", more: { "/home": home } };
  const homeOfA = ["org of A, A", "home"];

  it("keeps a drawer scoped while its middleware metadata is still loading", async () => {
    const page: RouteModule = { default: Rows, route: defineRoute({ meta: { tenant: {} }, data: rowsData }) };
    const routes: ClientRoute[] = [
      { id: "/home", path: "/home", page: { default: () => el("h1", { children: "home" }) } },
      { id: "/rows", path: "/rows", page: () => Promise.resolve(page) },
    ];
    const { requests, text, visit } = open("/home?tenant=a", { drawer: "/rows?q=1", routes, more: { "/home": {} } });
    await settle();
    expect(text()).toEqual(["home", "rows of A, A"]);
    expect(requests).toEqual([]);

    await visit("/rows?q=1&tenant=b");
    expect(requests).toEqual(["/rows?q=1"]);
    expect(text()).toEqual(["rows of nobody, nobody", "rows of nobody, nobody"]);
  });

  it("finds its data by the path the server names while its modules load", async () => {
    const page: RouteModule = { default: Rows, route: defineRoute({ meta: { tenant: {} }, data: rowsData }) };
    const routes: ClientRoute[] = [
      { id: "/home", path: "/home", page: { default: () => el("h1", { children: "home" }) } },
      { id: "/rows", path: "/rows", page: () => Promise.resolve(page) },
    ];
    const { requests, text, visit } = open("/home?tenant=a", { drawer: "/rows?x=1&q=1", routes, more: { "/home": {} }, paths: { "/rows?q=1&x=1": "/rows?q=1" } });
    await settle();
    expect(text()).toEqual(["home", "rows of A, A"]);
    expect(requests).toEqual([]);

    await visit("/rows?q=1&tenant=b");
    expect(requests).toEqual(["/rows?q=1"]);
    expect(text()).toEqual(["rows of nobody, nobody", "rows of nobody, nobody"]);
  });

  it("takes nothing the server left once the page has moved", async () => {
    const { requests, text, visit } = open("/home?tenant=a", { more: { "/home": home } });
    await settle();
    await visit("/rows?q=1&tenant=b");
    expect(requests).toEqual(["/rows?q=1"]);
    expect(seenA()).toEqual([]);
    expect(text()).toEqual(ofNobody);
  });

  it("leaves its data to no page with another query", async () => {
    const { requests, text, visit } = open("/home?tenant=a", beside);
    await settle();
    expect(text()).toEqual([...homeOfA, ...ofA]);
    expect(requests).toEqual([]);

    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual([...ofNobody, ...ofNobody]);
    expect(requests).toEqual(["/rows?q=1"]);
  });

  it("leaves it to no page that spells the view's own location", async () => {
    const { text, visit } = open("/home?tenant=a", beside);
    await settle();
    await visit("/rows?q=1");
    expect(text()).toEqual([...ofNobody, ...ofNobody]);
  });

  it("loads again where it is when the page's query changes", async () => {
    const { requests, text, visit } = open("/home?tenant=a", beside);
    await settle();
    await visit("/home?tenant=b");
    expect(text()).toEqual(["org of nobody, nobody", "home", ...ofNobody]);
    expect(new Set(requests.map((path) => path.replace(/ .*/, "")))).toEqual(new Set(["/home", "/rows?q=1"]));
    const { length } = requests;
    await visit("/home?tenant=c");
    expect(requests).toHaveLength(length);
  });

  it("fails without the old query's context when that load does", async () => {
    const { state, text, visit } = open("/home?tenant=a", beside);
    await settle();
    state.answer = "offline";
    await visit("/home?tenant=b");
    expect(text()).toEqual(["Something went wrong.", "Something went wrong."]);
  });

  it("keeps its data on a hash click in either view", async () => {
    const { requests, drawerHistory, text, visit } = open("/home?tenant=a", beside);
    await settle();
    await visit("/home?tenant=a#top");
    await drawerHistory.push("/rows?q=1#top");
    await settle();
    expect(text()).toEqual([...homeOfA, ...ofA]);
    expect(requests).toEqual([]);
  });

  it("has it again when it comes back while the page stayed", async () => {
    const { requests, drawerHistory, text } = open("/home?tenant=a", beside);
    await settle();
    await drawerHistory.push("/rows?q=2");
    await settle();
    expect(text()).toEqual([...homeOfA, ...ofNobody]);
    await drawerHistory.push("/rows?q=1");
    await settle();
    expect(text()).toEqual([...homeOfA, ...ofA]);
    expect(requests).toEqual(["/rows?q=2"]);
  });
});

function clock() {
  let time = 0;
  return { cache: { ttl: 100, now: () => time }, tick: (ms: number) => (time += ms) };
}

describe("the server's data for one query, over time", () => {
  it("is gone on the way back after the ttl", async () => {
    const { cache, tick } = clock();
    const { requests, text, visit } = open("/rows?q=1&tenant=a", { cache });
    await settle();
    await visit("/rows?q=1&tenant=b");
    tick(100);
    await visit("/rows?q=1&tenant=a");
    expect(text()).toEqual(ofNobody);
    expect(requests).toEqual(["/rows?q=1"]);
  });

  it("outlives the ttl on screen, through a hash click", async () => {
    const { cache, tick } = clock();
    const { requests, text, visit } = open("/rows?q=1&tenant=a", { cache });
    await settle();
    tick(1000);
    await visit("/rows?q=1&tenant=a#top");
    expect(text()).toEqual(ofA);
    expect(requests).toEqual([]);
  });

  it("stays on screen until a revalidation answers", async () => {
    const { cache, tick } = clock();
    const { requests, text, visit } = open("/rows?q=1&tenant=a", { cache });
    await settle();
    tick(1000);
    void captured.revalidator?.revalidate();
    flush();
    expect(text()).toEqual(ofA);
    await settle();
    expect(text()).toEqual(ofNobody);
    expect(requests).toEqual(["/rows?q=1"]);
    await visit("/rows?q=1&tenant=b");
    expect(seenA()).toEqual([]);
  });
});

describe("a page the server rendered for a query /_data would get whole", () => {
  it("keeps its data when only a param no loader reads changes", async () => {
    const { requests, text, visit } = open("/rows?q=1");
    await settle();
    await visit("/rows?q=1&view=compact");
    expect(text()).toEqual(ofA);
    await visit("/home");
    expect(requests).toEqual(["/home skip 0"]);
  });

  it("shows a failed load for another value of a loader's param without its context", async () => {
    const { state, text, visit } = open("/rows?q=1");
    await settle();
    state.answer = "offline";
    await visit("/rows?q=2");
    expect(text()).toEqual(["Something went wrong."]);
    expect(seenA()).toEqual([]);
  });

  it("does so on a route whose meta only the client reads", async () => {
    const { requests, text, visit } = open("/rows?q=1&view=full", { clientMetaOnly: true, context: {} });
    await settle();
    await visit("/rows?q=1&view=compact");
    expect(text()).toEqual(["org of A, -", "rows of A, -"]);
    expect(requests).toEqual([]);
  });

  it("moves a drawer's data to the page on such a route", async () => {
    const { requests, text, visit } = open("/home?p=/rows", { clientMetaOnly: true, context: {}, drawer: "/rows?q=1", more: { "/home": { "$layout[0].org": "org of A" } } });
    await settle();
    await visit("/rows?q=1");
    expect(text().slice(0, 2)).toEqual(["org of A, -", "rows of A, -"]);
    expect(requests).toEqual([]);
  });

  it("does not when the server didn't say so, though no middleware sent a context", async () => {
    const { requests, text, visit } = open("/rows?q=1&tenant=a", { context: {} });
    await settle();
    expect(text()).toEqual(["org of A, -", "rows of A, -"]);
    await visit("/rows?q=1&tenant=b");
    expect(text()).toEqual(ofNobody);
    expect(seenA()).toEqual([]);
    expect(requests).toEqual(["/rows?q=1"]);
  });

  it("does so on a route without meta, which no middleware runs on", async () => {
    const { requests, text, visit } = open("/rows?q=1&view=full", { meta: false });
    await settle();
    await visit("/rows?q=1&view=compact");
    expect(text()).toEqual(ofA);
    expect(requests).toEqual([]);
  });
});
