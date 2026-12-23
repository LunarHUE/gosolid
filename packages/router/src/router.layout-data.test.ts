// @vitest-environment jsdom
// Layout data: each layout reads its own keys, sibling routes under the same
// layout reuse them, and query() params key the data cache.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useRevalidator,
  type ClientRoute,
  type Revalidator,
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

interface Request {
  readonly path: string;
  readonly skip: string | null;
}

/**
 * Answers `/orgs/<org>/<tab>` as Go would for the routes below: the org
 * layout's `$layout[1].org` unless skipped, and the machines page's `list`,
 * which reads the `page` query param.
 */
function fakeFetch() {
  const requests: Request[] = [];
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const params = new URL(url, "http://x").searchParams;
    const path = params.get("path") ?? "";
    const skip = params.get("skip");
    requests.push({ path, skip });
    const target = new URL(path, "http://x");
    const [, , org = "", tab] = target.pathname.split("/");
    const frames: unknown[] = [{ type: "match", buildId: "dev", route: tab ?? "", params: { org } }];
    if (!(skip ?? "").split(",").includes("1")) frames.push({ type: "data", key: "$layout[1].org", ok: true, data: `org ${org} #${requests.length}` });
    if (tab === "machines") frames.push({ type: "data", key: "list", ok: true, data: `${org} page ${target.searchParams.get("page") ?? ""}` });
    frames.push({ type: "done" });
    return Promise.resolve(ndjson(frames));
  });
  return { fetch, requests };
}

const keys = (data: object): string => Object.keys(data).join(",");

const root: RouteModule = { default: (props: { readonly children?: JSX.Element }) => el("div", { get children() { return props.children; } }) };

const orgLayout: RouteModule = {
  default: (props: { readonly data: { readonly org: DataRead<string> }; readonly children?: JSX.Element }) =>
    el("section", {
      get children() {
        return [
          el("h1", {
            get children() {
              return props.data.org.data() ?? props.data.org.status();
            },
          }),
          el("i", {
            class: "layout-keys",
            get children() {
              return keys(props.data);
            },
          }),
          props.children,
        ];
      },
    }),
  route: {
    data: { org: { capability: "org.get", input: { variables: [{ id: { $param: "org" }, q: { $search: "q" } }] } } },
    // A layout's head reads the layout's own keys, not the page's.
    head: (props: { readonly data: { readonly org?: DataRead<string> } }) => ({ title: `${props.data.org?.data() ?? "-"} [${keys(props.data)}]` }),
  },
};

const machines: RouteModule = {
  default: (props: { readonly data: { readonly list: DataRead<string> } }) =>
    el("p", {
      get children() {
        return `${props.data.list.data() ?? props.data.list.status()} [${keys(props.data)}]`;
      },
    }),
  route: { data: { list: { capability: "machine.list", input: { org: { $param: "org" }, page: { $search: "page" } } } } },
};

const settings: RouteModule = {
  default: (props: { readonly data: object }) => el("p", { children: `settings [${keys(props.data)}]` }),
};

const routes: readonly ClientRoute[] = [
  { id: "/orgs/[org]/machines", path: "/orgs/{org}/machines", layouts: [root, orgLayout], page: machines },
  { id: "/orgs/[org]/settings", path: "/orgs/{org}/settings", layouts: [root, orgLayout], page: settings },
];

const captured: { revalidator?: Revalidator } = {};

function Probe(): JSX.Element {
  captured.revalidator = useRevalidator();
  return null;
}

function mount(path: string) {
  const { fetch, requests } = fakeFetch();
  const cache = createSharedDataCache({ fetch });
  const history = createMemoryHistory([path]);
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        history,
        get children() {
          return [createComponent(Probe, {}), createComponent(RouterView, {})];
        },
      }),
    container,
  );
  const text = (selector: string): string => container.querySelector(selector)?.textContent ?? "";
  return {
    requests,
    history,
    heading: () => text("h1"),
    layoutKeys: () => text(".layout-keys"),
    page: () => text("p"),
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
  delete captured.revalidator;
});

describe("layout data", () => {
  it("gives the layout its own keys and the page its own", async () => {
    const app = mount("/orgs/o1/machines?page=1");
    await settle();
    expect(app.requests).toEqual([{ path: "/orgs/o1/machines?page=1", skip: null }]);
    expect(app.heading()).toBe("org o1 #1");
    expect(app.layoutKeys()).toBe("org");
    expect(app.page()).toBe("o1 page 1 [list]");
    expect(document.title).toBe("org o1 #1 [org]");
    app.dispose();
  });

  it("keeps the layout's data across sibling routes and skips its level", async () => {
    const app = mount("/orgs/o1/machines");
    await settle();
    await app.history.push("/orgs/o1/settings");
    // The layout never goes back to pending while the sibling loads.
    expect(app.heading()).toBe("org o1 #1");
    await settle();
    expect(app.requests.at(-1)).toEqual({ path: "/orgs/o1/settings", skip: "1" });
    expect(app.heading()).toBe("org o1 #1");
    expect(app.page()).toBe("settings []");

    // The machines page is still fresh: no request at all.
    await app.history.push("/orgs/o1/machines");
    await settle();
    expect(app.requests).toHaveLength(2);

    await app.history.push("/orgs/o1/machines?page=3");
    await settle();
    expect(app.requests.at(-1)).toEqual({ path: "/orgs/o1/machines?page=3", skip: "1" });
    expect(app.heading()).toBe("org o1 #1");
    expect(app.page()).toBe("o1 page 3 [list]");
    app.dispose();
  });

  it("loads the layout again when its params change", async () => {
    const app = mount("/orgs/o1/settings");
    await settle();
    await app.history.push("/orgs/o2/settings");
    await settle();
    expect(app.requests).toEqual([
      { path: "/orgs/o1/settings", skip: null },
      { path: "/orgs/o2/settings", skip: null },
    ]);
    expect(app.heading()).toBe("org o2 #2");
    app.dispose();
  });

  it("reuses a nested query binding until its value changes", async () => {
    const app = mount("/orgs/o1/settings?q=one");
    await settle();
    await app.history.push("/orgs/o1/machines?q=one&tab=a");
    await settle();
    await app.history.push("/orgs/o1/machines?q=two&tab=a");
    await settle();
    expect(app.requests).toEqual([
      { path: "/orgs/o1/settings?q=one", skip: null },
      { path: "/orgs/o1/machines?q=one", skip: "1" },
      { path: "/orgs/o1/machines?q=two", skip: null },
    ]);
    app.dispose();
  });

  it("loads the layout again on revalidate", async () => {
    const app = mount("/orgs/o1/settings");
    await settle();
    await captured.revalidator?.revalidate();
    await settle();
    expect(app.requests).toEqual([
      { path: "/orgs/o1/settings", skip: null },
      { path: "/orgs/o1/settings", skip: null },
    ]);
    expect(app.heading()).toBe("org o1 #2");

    // And sibling routes after it reuse the fresh copy.
    await app.history.push("/orgs/o1/machines");
    await settle();
    expect(app.requests.at(-1)).toEqual({ path: "/orgs/o1/machines", skip: "1" });
    expect(app.heading()).toBe("org o1 #2");
    app.dispose();
  });
});

describe("not-found", () => {
  it("gives the layouts around the not-found route their data", async () => {
    const requests: string[] = [];
    const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
      requests.push(new URL(url, "http://x").searchParams.get("path") ?? "");
      return Promise.resolve(
        ndjson([
          { type: "match", buildId: "dev", route: "not-found", params: {} },
          { type: "data", key: "$layout[0].site", ok: true, data: "Acme" },
          { type: "done" },
        ]),
      );
    });
    const site: RouteModule = {
      default: (props: { readonly data: { readonly site: DataRead<string> }; readonly children?: JSX.Element }) =>
        el("div", {
          get children() {
            return [el("h1", { get children() { return props.data.site.data() ?? props.data.site.status(); } }), props.children];
          },
        }),
      route: { data: { site: { capability: "site.info", input: {} } } },
    };
    const table: readonly ClientRoute[] = [
      { id: "/", path: "/", layouts: [site], page: { default: () => el("p", { children: "home" }) } },
      { id: "not-found", path: "/_not-found", layouts: [site], page: { default: () => el("p", { children: "missing" }) } },
    ];
    const container = document.createElement("div");
    const dispose = render(
      () =>
        createComponent(RouterProvider, {
          routes: table,
          cache: createSharedDataCache({ fetch }),
          history: createMemoryHistory(["/nope"]),
          get children() {
            return createComponent(RouterView, {});
          },
        }),
      container,
    );
    await settle();
    expect(container.querySelector("h1")?.textContent).toBe("Acme");
    expect(container.querySelector("p")?.textContent).toBe("missing");
    expect(requests).toEqual(["/nope"]);
    dispose();
  });
});

describe("query() params", () => {
  it("loads the data again when a param it reads changes, and only then", async () => {
    const app = mount("/orgs/o1/machines?page=1&status=on");
    await settle();
    expect(app.requests).toEqual([{ path: "/orgs/o1/machines?page=1", skip: null }]);

    // A query param no loader reads stays on the client.
    await app.history.push("/orgs/o1/machines?page=1&status=off");
    await settle();
    expect(app.requests).toHaveLength(1);

    await app.history.push("/orgs/o1/machines?status=off&page=2");
    await settle();
    expect(app.requests.at(-1)).toEqual({ path: "/orgs/o1/machines?page=2", skip: "1" });
    expect(app.page()).toBe("o1 page 2 [list]");
    expect(app.heading()).toBe("org o1 #1");

    // Back to a page the cache still has fresh.
    await app.history.push("/orgs/o1/machines?page=1");
    await settle();
    expect(app.requests).toHaveLength(2);
    expect(app.page()).toBe("o1 page 1 [list]");
    app.dispose();
  });
});
