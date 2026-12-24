// @vitest-environment jsdom
// How long a capability's client hooks live, from the dogfood report in #246:
// `subscribe` runs once per view and call, and `hydrate` once per value the
// server sent, whatever else the view does.
import { render, type JSX } from "@solidjs/web";
import { createMemo, createComponent, createSignal, flush, onCleanup } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearClientCapabilities, defineClientCapability, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useRouter,
  type ClientRoute,
  type RouteModule,
  type Router,
  type RouterHistory,
  type RouterViewProps,
} from "./router.js";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

type Reads = Readonly<Record<string, DataRead<string>>>;

const text = (name: string, read: DataRead<string> | undefined): string => `${name}=${read?.data() ?? "none"};`;

const layout: RouteModule = {
  default: (props: { readonly data: Reads; readonly children?: JSX.Element }) => [() => text("org", props.data["org"]), props.children],
  route: { data: { org: { capability: "org.live", input: { org: { $param: "org" } } } } },
};

const machine: RouteModule = {
  default: (props: { readonly data: Reads }) => [() => text("machine", props.data["machine"]), () => text("plain", props.data["plain"])],
  route: {
    data: {
      machine: { capability: "machine.live", input: { id: { $param: "id" }, range: { $search: "range" } } },
      plain: { capability: "plain.get", input: {} },
    },
  },
};

const missing: RouteModule = {
  default: (props: { readonly data: Reads }) => [() => text("hint", props.data["hint"])],
  route: { data: { hint: { capability: "hint.live", input: {} } } },
};

const layouts = [layout];
const layoutIds = ["src/routes/orgs/[org]/layout.tsx"];

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: { default: () => "home" } },
  { id: "/orgs/[org]/about", path: "/orgs/{org}/about", layouts, layoutIds, page: { default: () => "about" } },
  { id: "/orgs/[org]/machines/[id]", path: "/orgs/{org}/machines/{id}", layouts, layoutIds, page: machine },
  { id: "/machines/[id]", path: "/machines/{id}", page: machine },
  { id: "not-found", path: "", page: missing },
];

const log: string[] = [];
let hydrated: string[] = [];
/** Bumped by a test to change what the server answers. */
let version = 1;
/** Ids the middleware turns away. */
const denied = new Set<string>();
/** Ids whose required loader fails. */
const failing = new Set<string>();
const pushes = new Map<string, (value: string) => void>();

const value = (key: string, data: string) => ({ type: "data", key, ok: true, data });

const fetchData = vi.fn<(url: string) => Promise<Response>>(async (url) => {
  const { pathname } = new URL(new URL(url, "http://x").searchParams.get("path") ?? "", "http://x");
  const org = pathname.split("/")[2] ?? "";
  const id = pathname.split("/").at(-1) ?? "";
  const frames = denied.has(id)
    ? [{ type: "status", status: 403 }]
    : [
        value("$layout[0].org", `${org} v${version}`),
        failing.has(id) ? { type: "data", key: "machine", ok: false, error: { code: "not_found" } } : value("machine", `${id} v${version}`),
        value("plain", `v${version}`),
        value("$notFound.hint", `hint v${version}`),
        { type: "done" },
      ];
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
});

/** Registers a `subscribe` hook that logs its runs and disposals under `label`. */
function subscribeTo(capability: string, label = capability): void {
  defineClientCapability(capability, {
    subscribe(input): DataRead<string> {
      const call = `${label} ${Object.values(input).map(String).join(" ")}`.trim();
      const [pushed, push] = createSignal<string>();
      pushes.set(call, push);
      log.push(`+${call}`);
      onCleanup(() => log.push(`-${call}`));
      const data = createMemo(() => pushed() ?? "live");
      return { data, status: () => "success", error: () => undefined, retry: () => {} };
    },
  });
}

/** Registers a `hydrate` hook that records what it gets. */
function hydrateTo(capability: string): void {
  defineClientCapability(capability, {
    hydrate: (input, payload) => void hydrated.push(`${JSON.stringify(Object.values(input).filter(Boolean))} ${String(payload)}`),
  });
}

/** Records what the hooks get, and throws for the values in `bad`. */
function hydrateUnless(bad: ReadonlySet<string>): void {
  for (const capability of ["machine.live", "plain.get"]) {
    defineClientCapability(capability, {
      hydrate(_input, payload) {
        const got = `${capability} ${String(payload)}`;
        if (bad.has(got)) throw new Error("hydrate failed");
        hydrated.push(got);
      },
    });
  }
}

const disposers: (() => void)[] = [];

function mount(views: Readonly<Record<string, RouterHistory>>, viewProps: RouterViewProps = {}, table = routes) {
  const container = document.createElement("div");
  let router: Router | undefined;
  const Views = () => {
    router = useRouter();
    return Object.entries(views).map(([name, history]) => createComponent(RouterView, { ...viewProps, name, history }));
  };
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes: table,
        cache: createSharedDataCache({ fetch: fetchData }),
        get children() {
          return createComponent(Views, {});
        },
      }),
    container,
  );
  disposers.push(dispose);
  if (router === undefined) throw new Error("no router");
  return { router, dispose, container };
}

/** What `run` adds to the subscription log: what it starts, then what it stops. */
async function changes(run: () => unknown): Promise<string[]> {
  log.length = 0;
  await run();
  await settle();
  return [...log.filter((line) => line.startsWith("+")), ...log.filter((line) => line.startsWith("-"))];
}

beforeEach(() => {
  log.length = 0;
  hydrated = [];
  version = 1;
  denied.clear();
  failing.clear();
  pushes.clear();
  fetchData.mockClear();
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  flush();
  clearClientCapabilities();
});

describe("subscribe", () => {
  beforeEach(() => {
    subscribeTo("org.live", "org");
    subscribeTo("machine.live", "machine");
  });

  it("survives client-only search changes and keeps its value", async () => {
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    const app = mount({ page });
    await settle();
    expect(new Set(log)).toEqual(new Set(["+machine m1", "+org a"]));
    expect(log).toHaveLength(2);
    pushes.get("machine m1")?.("pushed");
    await settle();
    expect(await changes(() => page.push("/orgs/a/machines/m1?filter=x"))).toEqual([]);
    expect(await changes(() => page.push("/orgs/a/machines/m1?filter=xx#rows"))).toEqual([]);
    expect(app.container.textContent).toBe("org=live;machine=pushed;plain=v1;");
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  it("survives revalidate(), while the loader's keys update", async () => {
    const app = mount({ page: createMemoryHistory(["/orgs/a/machines/m1"]) });
    await settle();
    pushes.get("machine m1")?.("pushed");
    version = 2;
    expect(await changes(() => app.router.revalidate())).toEqual([]);
    expect(await changes(() => app.router.revalidate("/orgs/a/machines/m1"))).toEqual([]);
    expect(app.container.textContent).toBe("org=live;machine=pushed;plain=v2;");
    expect(fetchData).toHaveBeenCalledTimes(3);
  });

  it("moves when its own params or query change, and only then", async () => {
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    mount({ page });
    await settle();
    expect(await changes(() => page.push("/orgs/a/machines/m2"))).toEqual(["+machine m2", "-machine m1"]);
    expect(await changes(() => page.push("/orgs/a/machines/m2?range=1h"))).toEqual(["+machine m2 1h", "-machine m2"]);
    expect(await changes(() => page.push("/orgs/a/about"))).toEqual(["-machine m2 1h"]);
    expect(await changes(() => page.push("/orgs/b/about"))).toEqual(["+org b", "-org a"]);
    expect(await changes(() => page.push("/"))).toEqual(["-org b"]);
  });

  it("belongs to one view", async () => {
    const page = createMemoryHistory(["/orgs/a/about"]);
    const peek = createMemoryHistory(["/orgs/a/about"]);
    const app = mount({ page, peek });
    await settle();
    expect(log).toEqual(["+org a", "+org a"]);
    expect(await changes(() => peek.push("/"))).toEqual(["-org a"]);
    expect(await changes(() => page.push("/orgs/a/about?tab=x"))).toEqual([]);
    expect(await changes(() => app.dispose())).toEqual(["-org a"]);
  });

  it("stays in the layouts a stopped navigation keeps, and leaves with the page", async () => {
    denied.add("m2");
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    mount({ page }, { status: (props) => [() => String(props.status)] });
    await settle();
    expect(await changes(() => page.push("/orgs/a/machines/m2"))).toEqual(["-machine m1"]);
    expect(await changes(() => page.push("/orgs/a/machines/m2?again=1"))).toEqual([]);
    expect(await changes(() => page.push("/orgs/a/machines/m1"))).toEqual(["+machine m1"]);
    // Another org's layout isn't shared.
    expect(await changes(() => page.push("/orgs/b/machines/m2"))).toEqual(["-machine m1", "-org a"]);
  });

  it("moves to a hook registered since, on the next navigation", async () => {
    const page = createMemoryHistory(["/orgs/a/about"]);
    mount({ page });
    await settle();
    subscribeTo("org.live", "new");
    expect(await changes(() => page.push("/orgs/a/about?tab=x"))).toEqual(["+new a", "-org a"]);
  });

  it("runs once for a not-found page's own key", async () => {
    subscribeTo("hint.live", "hint");
    failing.add("m1");
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    const app = mount({ page });
    await settle();
    expect(app.container.textContent).toContain("hint=live;");
    expect(log.filter((line) => line.startsWith("+hint"))).toHaveLength(1);
    expect(await changes(() => page.push("/orgs/a/machines/m1?filter=x"))).toEqual([]);
    expect(await changes(() => page.push("/"))).toEqual(["-hint", "-machine m1", "-org a"]);
  });

  it("reads the loader's newest value when the hook returns nothing", async () => {
    // Untyped callers can return nothing to leave a call to its loader.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    defineClientCapability("machine.live", { subscribe: () => undefined as unknown as DataRead<string> });
    const app = mount({ page: createMemoryHistory(["/orgs/a/machines/m1"]) });
    await settle();
    expect(app.container.textContent).toContain("machine=m1 v1;");
    version = 2;
    await app.router.revalidate();
    await settle();
    expect(app.container.textContent).toContain("machine=m1 v2;");
  });
});

// Neither input names the org: the hook and the loader take it from elsewhere,
// such as the URL and the middleware.
describe("subscribe without the org in its input", () => {
  const { default: Layout } = layout;
  const { default: Page } = machine;
  const tenant = { default: Layout, route: { data: { org: { capability: "org.live", input: {} } } } };
  const page = { default: Page, route: { data: { machine: { capability: "machine.live", input: {} } } } };
  const other = { default: Layout, route: tenant.route };
  const table = (ids: boolean): readonly ClientRoute[] => {
    const shared = { layouts: [tenant], ...(ids ? { layoutIds } : {}) };
    return [
      { id: "/orgs/[org]/machines/[id]", path: "/orgs/{org}/machines/{id}", ...shared, page },
      { id: "/orgs/[org]/disks/[id]", path: "/orgs/{org}/disks/{id}", ...shared, page },
      { id: "/teams/[org]/about", path: "/teams/{org}/about", layouts: [other], ...(ids ? { layoutIds: ["src/routes/teams/[org]/layout.tsx"] } : {}), page: { default: () => "about" } },
      { id: "not-found", path: "", page: missing },
    ];
  };
  let at = "";

  beforeEach(() => {
    for (const label of ["org", "machine", "hint"]) {
      defineClientCapability(`${label}.live`, {
        subscribe(): DataRead<string> {
          const call = `${label} ${at}`;
          log.push(`+${call}`);
          onCleanup(() => log.push(`-${call}`));
          return { data: () => call, status: () => "success", error: () => undefined, retry: () => {} };
        },
      });
    }
  });

  it.each([true, false])("moves with the params of the layout's folder and of the page (layoutIds: %s)", async (ids) => {
    const history = createMemoryHistory(["/orgs/a/machines/1"]);
    const go = (path: string) => {
      at = path;
      return changes(() => history.push(path));
    };
    at = "/orgs/a/machines/1";
    denied.add("denied");
    const app = mount({ page: history }, { status: (props) => [() => String(props.status)] }, table(ids));
    await settle();
    expect(app.container.textContent).toContain("org=org /orgs/a/machines/1;machine=machine /orgs/a/machines/1;");

    expect(await go("/orgs/b/machines/1")).toEqual(expect.arrayContaining(["+org /orgs/b/machines/1", "-org /orgs/a/machines/1"]));
    expect(app.container.textContent).toContain("org=org /orgs/b/machines/1;machine=machine /orgs/b/machines/1;");

    // The layout keeps its own through its pages' params, a search, a reload and a stop.
    expect(await go("/orgs/b/machines/2")).toEqual(["+machine /orgs/b/machines/2", "-machine /orgs/b/machines/1"]);
    expect(await go("/orgs/b/machines/2?filter=x")).toEqual([]);
    expect(await changes(() => app.router.revalidate())).toEqual([]);
    expect(await go("/orgs/b/disks/2")).toEqual(["+machine /orgs/b/disks/2", "-machine /orgs/b/machines/2"]);
    expect(await go("/orgs/b/disks/denied")).toEqual(["-machine /orgs/b/disks/2"]);
    expect(await go("/orgs/b/disks/2")).toEqual(["+machine /orgs/b/disks/2"]);

    // Another layout with the same key, call and params.
    expect(await go("/teams/b/about")).toEqual(expect.arrayContaining(["+org /teams/b/about", "-org /orgs/b/machines/1"]));
  });

  it("moves a not-found page's own with the path", async () => {
    const history = createMemoryHistory(["/nowhere/a"]);
    at = "/nowhere/a";
    mount({ page: history }, {}, table(true));
    await settle();
    expect(log).toEqual(["+hint /nowhere/a"]);
    at = "/nowhere/b";
    expect(await changes(() => history.push(at))).toEqual(["+hint /nowhere/b", "-hint /nowhere/a"]);
  });
});

describe("hydrate", () => {
  beforeEach(() => hydrateTo("machine.live"));

  it("gets each value once, however often the search changes", async () => {
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    const app = mount({ page });
    await settle();
    await page.push("/orgs/a/machines/m1?filter=x");
    await settle();
    await page.push("/orgs/a/machines/m1?filter=xx");
    await settle();
    expect(hydrated).toEqual(['["m1"] m1 v1']);

    // A reload is a new value, even when it is equal.
    await app.router.revalidate();
    await settle();
    version = 2;
    await app.router.revalidate();
    await settle();
    expect(hydrated).toEqual(['["m1"] m1 v1', '["m1"] m1 v1', '["m1"] m1 v2']);
    await page.push("/orgs/a/machines/m1?filter=x");
    await settle();
    expect(hydrated).toHaveLength(3);
  });

  it("isn't handed a value again by a second view, a preload or a return to the page", async () => {
    const page = createMemoryHistory(["/"]);
    const peek = createMemoryHistory(["/"]);
    const app = mount({ page, peek });
    await app.router.preload("/machines/[id]", { params: { id: "m1" } });
    await settle();
    expect(hydrated).toHaveLength(1);
    await page.push("/machines/m1");
    await peek.push("/machines/m1");
    await settle();
    await page.push("/");
    await settle();
    await page.push("/machines/m1");
    await settle();
    expect(hydrated).toEqual(['["m1"] m1 v1']);

    // One reload reaches two views, and the hook once.
    version = 2;
    app.router.cache.refresh();
    await settle();
    expect(hydrated).toEqual(['["m1"] m1 v1', '["m1"] m1 v2']);
    // The other view still listens after the first one leaves.
    await page.push("/");
    await settle();
    version = 3;
    app.router.cache.refresh();
    await settle();
    expect(hydrated.at(-1)).toBe('["m1"] m1 v3');
    expect(hydrated).toHaveLength(3);
  });

  it("isn't handed a layout's value again by a stop, and still gets its retry", async () => {
    clearClientCapabilities();
    hydrateTo("org.live");
    denied.add("m2");
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    const app = mount({ page }, { status: (props) => [() => String(props.status)] });
    await settle();
    await page.push("/orgs/a/machines/m2");
    await settle();
    await page.push("/orgs/a/machines/m2?again=1");
    await settle();
    await page.push("/orgs/a/machines/m1");
    await settle();
    expect(hydrated).toEqual(['["a"] a v1']);

    // The reload is stopped, so the view keeps an entry the cache let go of.
    const read = app.router.cache.acquire("/orgs/a/machines/m1").client.createDataRead("$layout[0].org");
    denied.add("m1");
    await app.router.revalidate();
    await settle();
    denied.clear();
    version = 2;
    read.retry();
    await settle();
    expect(hydrated).toEqual(['["a"] a v1', '["a"] a v2']);
  });

  it("gives a hook registered since the value on screen", async () => {
    const page = createMemoryHistory(["/orgs/a/machines/m1"]);
    mount({ page });
    await settle();
    hydrateTo("machine.live");
    await page.push("/orgs/a/machines/m1?filter=x");
    await settle();
    expect(hydrated).toEqual(['["m1"] m1 v1', '["m1"] m1 v1']);
  });

  describe("when the hook throws", () => {
    // A navigation reports what a hook throws as an unhandled rejection.
    const rejected: unknown[] = [];
    const record = (reason: unknown): void => void rejected.push(reason);

    beforeEach(() => {
      rejected.length = 0;
      process.on("unhandledRejection", record);
    });

    afterEach(() => {
      process.off("unhandledRejection", record);
    });

    it("keeps handing another view its values", async () => {
      hydrateUnless(new Set(["machine.live 2 v1"]));
      const page = createMemoryHistory(["/machines/1"]);
      const app = mount({ page, peek: createMemoryHistory(["/machines/1"]) });
      await settle();
      // In the cache already, so the hook throws as the view moves there.
      app.router.cache.prefetch("/machines/2");
      await settle();
      await page.push("/machines/2");
      await settle();
      expect(rejected).toEqual([new Error("hydrate failed")]);
      await page.push("/machines/3");
      await settle();
      hydrated = [];
      version = 2;
      app.router.cache.refresh();
      await settle();
      expect(hydrated.filter((got) => got.startsWith("machine")).toString()).toBe("machine.live 1 v2,machine.live 3 v2");
    });

    it("lets go of the keys before it, and hands the value over again later", async () => {
      const bad = new Set(["plain.get v1"]);
      const page = createMemoryHistory(["/"]);
      const app = mount({ page });
      // Loaded first, so both values are in when the view shows them.
      const entry = app.router.cache.prefetch("/machines/1");
      await settle();
      const listen = vi.spyOn(entry, "listen");
      hydrateUnless(bad);
      await page.push("/machines/1");
      await settle();
      expect(rejected).toEqual([new Error("hydrate failed")]);
      expect(hydrated).toEqual(["machine.live 1 v1"]);
      expect(listen).toHaveBeenCalledTimes(1);

      await page.push("/");
      await settle();
      app.router.cache.seed("/machines/1", { machine: "seeded" });
      expect(hydrated).toEqual(["machine.live 1 v1"]);
      app.router.cache.seed("/machines/1", { machine: "1 v1" });

      bad.clear();
      await page.push("/machines/1");
      await settle();
      expect(hydrated).toEqual(["machine.live 1 v1", "plain.get v1"]);
    });
  });
});
