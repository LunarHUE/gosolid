// @vitest-environment jsdom
// A layout under a dynamic folder never pairs one tenant's params with
// another's data or context, on an allowed navigation or a stopped one.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineClientCapability } from "./capabilities.js";
import type { AcquireOptions, DataCacheEntry, SharedDataCache } from "./cache.js";
import type { DataErrorCode, DataRead, JsonValue } from "./index.js";
import { createMemoryHistory, createSharedDataCache, RouterProvider, RouterView, useParams, useRouter, type ClientRoute, type RouteModule } from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

interface LayoutProps {
  readonly params: { readonly org?: string };
  readonly context: { readonly org?: string };
  readonly data: { readonly current: DataRead<string> };
  readonly children?: JSX.Element;
}

const mounts: string[] = [];

const root: RouteModule = {
  default: (props: { readonly data: { readonly site: DataRead<string> }; readonly children?: JSX.Element }) => [
    el("header", { get children() { return props.data.site.data(); } }),
    props.children,
  ],
  route: { data: { site: { capability: "site.info", input: { q: { $search: "q" } } } } },
};

const orgLayout = (input: Record<string, { readonly $param: string }>): RouteModule => ({
  default: (props: LayoutProps) => {
    mounts.push(props.params.org ?? "");
    return [
      el("h1", { get children() { return `${props.params.org}|${props.data.current.data()}|${props.context.org}`; } }),
      props.children,
    ];
  },
  route: { data: { current: { capability: "tenant.current", input } } },
});

const page: RouteModule = {
  default: (props: { readonly data: { readonly own: DataRead<string> } }) => el("p", { get children() { return props.data.own.data(); } }),
  route: { data: { own: { capability: "tenant.current", input: {} } } },
};

const files = ["src/routes/layout.tsx", "src/routes/orgs/[org]/layout.tsx"];

function table(input: Record<string, { readonly $param: string }>, ids: boolean): readonly ClientRoute[] {
  const layouts = [root, orgLayout(input)];
  const shared = { layouts, ...(ids ? { layoutIds: files } : {}), page };
  return [
    { id: "/", path: "/{$}", layouts: [root], ...(ids ? { layoutIds: files.slice(0, 1) } : {}), page },
    { id: "/orgs/[org]/x", path: "/orgs/{org}/x", ...shared },
    { id: "/orgs/[org]/secret", path: "/orgs/{org}/secret", ...shared },
    { id: "/orgs/[org]/items/[id]", path: "/orgs/{org}/items/{id}", ...shared },
  ];
}

// Go's answers: the org comes from the middleware, which stops org `c`, every
// `secret` page and the item `denied`.
function serve() {
  const revoked = new Set<string>();
  const requests: string[] = [];
  const fetch = vi.fn<(url: string) => Promise<Response>>((url) => {
    const asked = new URL(url, "http://x").searchParams;
    const path = new URL(asked.get("path") ?? "", "http://x");
    const skip = (asked.get("skip") ?? "").split(",").filter((level) => level !== "");
    requests.push(path.pathname + path.search + (skip.length > 0 ? ` skip ${skip.join(",")}` : ""));
    const [, , org = "", tab, id] = path.pathname.split("/");
    const name = org.toUpperCase();
    const frames =
      org === "c" || tab === "secret" || id === "denied" || revoked.has(path.pathname)
        ? [{ type: "status", status: 403 }]
        : [
            { type: "match", buildId: "dev", route: "", params: {} },
            { type: "context", context: { org: name } },
            ...(skip.includes("0") ? [] : [{ type: "data", key: "$layout[0].site", ok: true, data: `site ${path.searchParams.get("q") ?? ""}` }]),
            ...(org === "" || skip.includes("1") ? [] : [{ type: "data", key: "$layout[1].current", ok: true, data: name }]),
            { type: "data", key: "own", ok: true, data: name },
            { type: "done" },
          ];
    return Promise.resolve(new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } }));
  });
  return { fetch, requests, revoked };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

const cleanups: (() => void)[] = [];

async function open(path: string, { input = {}, ids = true, routes = table(input, ids), wrap = (cache) => cache }: { readonly wrap?: (cache: SharedDataCache) => SharedDataCache; readonly input?: Record<string, { readonly $param: string }>; readonly ids?: boolean; readonly routes?: readonly ClientRoute[] } = {}) {
  const { fetch, requests, revoked } = serve();
  let time = 0;
  let router!: ReturnType<typeof useRouter>;
  const history = createMemoryHistory([path]);
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: wrap(createSharedDataCache({ fetch, now: () => time })),
        history,
        get children() {
          router = useRouter();
          return createComponent(RouterView, {
            status: (props) => {
              const params = useParams();
              return el("b", { get children() { return `${props.status} ${JSON.stringify(params())}`; } });
            },
          });
        },
      }),
    container,
  );
  cleanups.push(dispose, () => container.remove());
  await settle();
  const text = (selector: string): string | undefined => container.querySelector(selector)?.textContent;
  return {
    requests,
    dispose,
    revalidate: () => router.revalidate(),
    revoke: (pathname: string) => revoked.add(pathname),
    go: async (to: string) => {
      await history.push(to);
      await settle();
    },
    wait: (ms: number) => (time += ms),
    site: () => text("header"),
    layout: () => text("h1"),
    page: () => text("p"),
    status: () => text("b"),
  };
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  mounts.length = 0;
});

describe("a layout loader that reads middleware context", () => {
  it.each([true, false])("loads again when the layout's param changes (layoutIds: %s)", async (ids) => {
    const app = await open("/orgs/a/x", { ids });
    expect(app.layout()).toBe("a|A|A");
    await app.go("/orgs/b/x");
    expect(app.layout()).toBe("b|B|B");
    expect(app.page()).toBe("B");
    // The root layout has no param of its own, so it is still skipped.
    expect(app.requests).toEqual(["/orgs/a/x", "/orgs/b/x skip 0"]);
    expect(mounts).toEqual(["a"]);

    await app.go("/orgs/a/x");
    expect(app.layout()).toBe("a|A|A");
  });

  it("loads again after a long stay, and by way of a page outside the layout", async () => {
    const app = await open("/orgs/a/x");
    app.wait(11_000);
    await app.go("/orgs/b/x");
    expect(app.layout()).toBe("b|B|B");
    await app.go("/");
    await app.go("/orgs/a/items/1");
    expect(app.layout()).toBe("a|A|A");
  });

  it("is reused while only a page's param changes", async () => {
    const app = await open("/orgs/a/items/1");
    await app.go("/orgs/a/items/2");
    await app.go("/orgs/a/x");
    expect(app.requests).toEqual(["/orgs/a/items/1", "/orgs/a/items/2 skip 0,1", "/orgs/a/x skip 0,1"]);
    expect(app.layout()).toBe("a|A|A");
    expect(mounts).toEqual(["a"]);
  });
});

describe("page cache lifetime", () => {
  it.each([true, false])("retries a hydrated failure after a 403 (visit home first: %s)", async (viaHome) => {
    const app = await open("/orgs/a/x", {
      wrap(cache) {
        cache.seed("/orgs/a/x", { "$layout[0].site": "site", "$layout[1].current": "A" }, { own: "loader_failed" });
        return cache;
      },
    });
    expect(app.requests).toEqual([]);
    await app.go("/orgs/a/secret");
    expect(app.status()).toBe('403 {"org":"a"}');
    if (viaHome) await app.go("/");
    await app.go("/orgs/a/x");
    expect(app.requests.at(-1)).toMatch(/^\/orgs\/a\/x\b/);
    expect(app.page()).toBe("A");
  });

  it.each([
    ["leaving directly", []],
    ["changing only the tab", ["/orgs/a/x?tab=two"]],
    ["opening and closing a query parameter", ["/orgs/a/x?p=/orgs/b/x", "/orgs/a/x"]],
  ] as const)("expires a page ten seconds after leaving it, after %s", async (_, paths) => {
    const app = await open("/orgs/a/x");
    for (const path of paths) await app.go(path);
    expect(app.requests).toEqual(["/orgs/a/x"]);
    await app.go("/");
    app.wait(10_000);
    await app.go("/orgs/a/x");
    expect(app.requests.filter((request) => request.startsWith("/orgs/a/x"))).toHaveLength(2);
  });

  it.each([9_999, 10_000])("counts time on a 403 toward the previous page's expiry (%i ms)", async (elapsed) => {
    const app = await open("/orgs/a/x");
    await app.go("/orgs/a/secret");
    expect(app.status()).toBe('403 {"org":"a"}');
    expect(app.layout()).toBe("a|A|A");
    app.wait(elapsed);
    await app.go("/orgs/a/x");
    expect(app.requests.filter((request) => request.startsWith("/orgs/a/x"))).toHaveLength(elapsed < 10_000 ? 1 : 2);
    expect(app.page()).toBe("A");
  });

  it("revalidates the hidden page immediately while a 403 retains its layout", async () => {
    const app = await open("/orgs/a/x");
    await app.go("/orgs/a/secret");
    app.revoke("/orgs/a/x");
    await app.revalidate();
    await app.go("/orgs/a/x");
    expect(app.status()).toBe('403 {"org":"a"}');
    expect(app.page()).toBeUndefined();
    expect(app.layout()).toBe("a|A|A");
  });

  it("shows the 403 of a page whose access was revoked while another 403 was showing", async () => {
    const app = await open("/orgs/a/x");
    await app.go("/orgs/a/secret");
    app.revoke("/orgs/a/x");
    app.wait(10_000);
    await app.go("/orgs/a/x");
    expect(app.status()).toBe('403 {"org":"a"}');
    expect(app.page()).toBeUndefined();
    expect(app.layout()).toBe("a|A|A");

    // The layout never left the screen, so its data is still skipped.
    app.wait(10_000);
    await app.go("/orgs/a/items/1");
    expect(app.requests.at(-1)).toBe("/orgs/a/items/1 skip 0,1");
    expect([app.layout(), app.page(), app.status()]).toEqual(["a|A|A", "A", undefined]);
  });

  it("expires a page it came back to from a 403", async () => {
    const app = await open("/orgs/a/x");
    await app.go("/orgs/a/secret");
    await app.go("/orgs/a/x");
    expect(app.requests).toEqual(["/orgs/a/x", "/orgs/a/secret skip 0,1"]);
    await app.go("/");
    app.wait(10_000);
    await app.go("/orgs/a/x");
    expect(app.requests.at(-1)).toBe("/orgs/a/x skip 0");
  });

  it.each([
    ["/orgs/a/secret", "/orgs/a/x skip 0,1"],
    ["/orgs/b/secret", "/orgs/a/x skip 0"],
  ])("skips only the layouts still on screen after a long stay on %s", async (stopped, request) => {
    const app = await open("/orgs/a/x");
    await app.go(stopped);
    app.wait(10_000);
    await app.go("/orgs/a/x");
    expect(app.requests.at(-1)).toBe(request);
    expect([app.layout(), app.page()]).toEqual(["a|A|A", "A"]);
  });
});

/** SharedDataCache as 0.3.1 published it, which an app may have implemented. */
interface PublishedCache {
  acquire(path: string, options?: AcquireOptions): DataCacheEntry;
  release(entry: DataCacheEntry): void;
  prefetch(path: string, options?: Pick<AcquireOptions, "layouts">): DataCacheEntry;
  seed(path: string, values: { readonly [key: string]: JsonValue }, errors?: { readonly [key: string]: DataErrorCode }): void;
  stream(path: string, values: { readonly [key: string]: PromiseLike<JsonValue> }): void;
  has(path: string): boolean;
  refresh(): void;
  invalidate(path?: string): void;
}

/** An app's own cache: it counts holds, and refuses to release one twice. */
class CountingCache implements PublishedCache {
  readonly #inner: PublishedCache;
  readonly #holds = new Map<DataCacheEntry, number>();
  constructor(inner: PublishedCache) {
    this.#inner = inner;
  }
  get holds(): Record<string, number> {
    return Object.fromEntries([...this.#holds].map(([entry, count]) => [entry.path, count]));
  }
  acquire(path: string, options?: AcquireOptions): DataCacheEntry {
    const entry = this.#inner.acquire(path, options);
    this.#holds.set(entry, (this.#holds.get(entry) ?? 0) + 1);
    return entry;
  }
  release(entry: DataCacheEntry): void {
    const count = this.#holds.get(entry);
    if (count === undefined) throw new Error(`released ${entry.path} without a hold`);
    if (count === 1) this.#holds.delete(entry);
    else this.#holds.set(entry, count - 1);
    this.#inner.release(entry);
  }
  prefetch(path: string, options?: Pick<AcquireOptions, "layouts">): DataCacheEntry {
    return this.#inner.prefetch(path, options);
  }
  seed(path: string, values: { readonly [key: string]: JsonValue }, errors?: { readonly [key: string]: DataErrorCode }): void {
    this.#inner.seed(path, values, errors);
  }
  stream(path: string, values: { readonly [key: string]: PromiseLike<JsonValue> }): void {
    this.#inner.stream(path, values);
  }
  has(path: string): boolean {
    return this.#inner.has(path);
  }
  refresh(): void {
    this.#inner.refresh();
  }
  invalidate(path?: string): void {
    this.#inner.invalidate(path);
  }
}

async function custom(path: string) {
  const made: CountingCache[] = [];
  const app = await open(path, {
    wrap: (inner) => {
      const cache = new CountingCache(inner);
      made.push(cache);
      return cache;
    },
  });
  return { ...app, holds: () => made[0]?.holds };
}

describe("a custom cache without retainLayouts", () => {
  it("has one hold on the entry on screen, over repeated stops and the navigations after them", async () => {
    const app = await custom("/orgs/a/x");
    expect(app.holds()).toEqual({ "/orgs/a/x": 1 });
    for (const path of ["/orgs/a/secret", "/orgs/a/items/denied", "/orgs/a/secret"]) {
      await app.go(path);
      expect(app.status()).toContain("403");
      expect(app.layout()).toBe("a|A|A");
      expect(app.holds()).toEqual({ "/orgs/a/x": 1 });
    }
    // The held entry still keeps its layouts' data, as before 0.3.2.
    app.wait(11_000);
    await app.go("/orgs/a/items/1");
    expect(app.requests.at(-1)).toBe("/orgs/a/items/1 skip 0,1");
    expect(app.holds()).toEqual({ "/orgs/a/items/1": 1 });

    await app.go("/orgs/a/secret");
    await app.go("/orgs/a/items/1");
    await app.go("/orgs/a/items/1?tab=two");
    expect(app.holds()).toEqual({ "/orgs/a/items/1": 1 });
    await app.go("/");
    expect(app.holds()).toEqual({ "/": 1 });
    app.dispose();
    expect(app.holds()).toEqual({});
  });

  it.each([
    ["the first load", "/orgs/a/secret", []],
    ["one stop", "/orgs/a/x", ["/orgs/a/secret"]],
    ["repeated stops", "/orgs/a/x", ["/orgs/a/secret", "/orgs/c/x"]],
  ])("releases every hold when the view is disposed after %s", async (_, first, stops) => {
    const app = await custom(first);
    for (const path of stops) await app.go(path);
    expect(app.status()).toContain("403");
    app.dispose();
    expect(app.holds()).toEqual({});
  });
});

describe("a navigation the middleware stops", () => {
  const input = { org: { $param: "org" } };

  it.each([
    ["the page's middleware", ["/orgs/b/secret"]],
    ["the layout's middleware", ["/orgs/c/x"]],
    ["the page's middleware, after the org was loaded", ["/orgs/b/x", "/orgs/a/x", "/orgs/b/secret"]],
  ])("takes the layout of another tenant off the screen: %s", async (_, paths) => {
    const seeded: [unknown, unknown][] = [];
    cleanups.push(defineClientCapability("tenant.current", { hydrate: (given, value) => void seeded.push([given, value]) }));
    const app = await open("/orgs/a/x", { input });
    for (const path of paths) await app.go(path);
    expect(app.layout()).toBeUndefined();
    expect(app.page()).toBeUndefined();
    expect(app.site()).toBe("site ");
    expect(app.status()).toBe(`403 {"org":"${paths.at(-1)?.split("/")[2]}"}`);
    // The page calls the capability with no input.
    const layoutCalls = seeded.filter(([given]) => JSON.stringify(given) !== "{}");
    expect(layoutCalls).not.toHaveLength(0);
    for (const [given, value] of layoutCalls) expect(given).toEqual({ org: String(value).toLowerCase() });

    await app.go("/orgs/b/x");
    expect(app.layout()).toBe("b|B|B");
    expect(app.status()).toBeUndefined();
  });

  it("keeps the layout when only a page's param changes", async () => {
    const app = await open("/orgs/a/items/1", { input });
    await app.go("/orgs/a/items/denied");
    expect(app.layout()).toBe("a|A|A");
    expect(app.status()).toBe('403 {"org":"a","id":"denied"}');
    expect(mounts).toEqual(["a"]);
  });

  it("hands hydrate hooks the query the shared layout's data was loaded with", async () => {
    const seeded: [unknown, unknown][] = [];
    cleanups.push(defineClientCapability("site.info", { hydrate: (given, value) => void seeded.push([given, value]) }));
    const app = await open("/orgs/a/x?q=1", { input });
    // Two in a row: the second stop starts from the first one's view.
    await app.go("/orgs/a/secret?q=2");
    await app.go("/orgs/b/secret?q=3");
    expect(app.status()).toBe('403 {"org":"b"}');
    expect(app.site()).toBe("site 1");
    expect(seeded.length).toBeGreaterThan(1);
    for (const pair of seeded) expect(pair).toEqual([{ q: "1" }, "site 1"]);
  });

  it("keeps the old params with the old data and context in a layout it only guesses about, over repeated stops", async () => {
    const seeded: [unknown, unknown][] = [];
    cleanups.push(defineClientCapability("tenant.current", { hydrate: (given, value) => void seeded.push([given, value]) }));
    const app = await open("/orgs/a/x", { input, ids: false });
    for (const org of ["b", "c"]) {
      await app.go(`/orgs/${org}/secret`);
      expect(app.layout()).toBe("a|A|A");
      expect(app.status()).toBe(`403 {"org":"${org}"}`);
    }
    expect(seeded.filter(([given]) => JSON.stringify(given) !== "{}").every(([given, value]) => JSON.stringify(given) === '{"org":"a"}' && value === "A")).toBe(true);
    expect(mounts).toEqual(["a"]);
    await app.go("/orgs/b/x");
    expect(app.layout()).toBe("b|B|B");
  });
});

const Outer = (props: LayoutProps): JSX.Element => {
  const params = useParams<{ readonly org?: string }>();
  mounts.push(props.params.org ?? "");
  return [
    el("h1", { get children() { return `${props.params.org}|${params().org}|${props.data.current.data()}|${props.context.org}`; } }),
    props.children,
  ];
};

// Routes other than the table above: `orgs/layout.tsx`, above `[org]`, and
// hand-written ones without ids.
const outer = (input: Record<string, { readonly $param: string }>): RouteModule => ({
  default: Outer,
  route: { data: { current: { capability: "tenant.current", input } } },
});
const outerIds = ["src/routes/layout.tsx", "src/routes/orgs/layout.tsx"];

describe("a layout above the param", () => {
  it("keeps its params with the data its input loaded when the org is stopped", async () => {
    const shared = { rootLayout: true, layouts: [root, outer({ org: { $param: "org" } })], layoutIds: outerIds, page };
    const app = await open("/orgs/a/x", {
      routes: [
        { id: "/orgs/[org]/x", path: "/orgs/{org}/x", ...shared },
        { id: "/orgs/[org]/secret", path: "/orgs/{org}/secret", ...shared },
      ],
    });
    for (const org of ["b", "c"]) {
      await app.go(`/orgs/${org}/secret`);
      expect(app.layout()).toBe("a|a|A|A");
      expect(app.status()).toBe(`403 {"org":"${org}"}`);
    }
    await app.go("/orgs/b/x");
    expect(app.layout()).toBe("b|b|B|B");
    expect(app.status()).toBeUndefined();
    expect(mounts).toEqual(["a"]);
  });

  it("stays, with its data reused, around a single hand-written route", async () => {
    const app = await open("/orgs/a/items/1", {
      routes: [{ id: "/orgs/[org]/items/[id]", path: "/orgs/{org}/items/{id}", rootLayout: true, layouts: [root, outer({})], page }],
    });
    await app.go("/orgs/a/items/2");
    expect(app.requests.at(-1)).toBe("/orgs/a/items/2 skip 0,1");
    await app.go("/orgs/a/items/denied");
    expect([app.site(), app.layout()]).toEqual(["site ", "a|a|A|A"]);
    await app.go("/orgs/b/items/1");
    expect(app.requests.at(-1)).toBe("/orgs/b/items/1 skip 0");
    expect(app.layout()).toBe("b|b|B|B");
    expect(mounts).toEqual(["a"]);
  });
});
