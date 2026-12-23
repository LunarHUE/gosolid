// @vitest-environment jsdom
// ReadAdapters in the browser: hydrating the page live-app.ssr.test.tsx
// rendered, then who subscribes and who cleans up as views navigate.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, type JSX } from "@solidjs/web";
import { createComponent, createSignal, flush, onCleanup } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateApp } from "./client.js";
import { FleetDocument, MachineDocument, operationOf, routes, transport } from "./fixtures/live-app.js";
import { cap, clearClientCapabilities, defineClientCapability, defineRoute, param, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useRouter,
  type ClientRoute,
  type RouteErrorProps,
  type Router,
  type RouterHistory,
} from "./router.js";

const machineOp = (id: string): string => operationOf(MachineDocument, { id });
const fleetOp = (org: string): string => operationOf(FleetDocument, { org, first: 5 });

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

const failing = new Set<string>();
let hold: Promise<void> | undefined;

/** Answers `/_data` with machines named after their id, or an error for an id in `failing`. */
const fetchData = vi.fn<(url: string) => Promise<Response>>(async (url) => {
  await hold;
  const { pathname } = new URL(new URL(url, "http://x").searchParams.get("path") ?? "", "http://x");
  const id = pathname.split("/")[2];
  const frames: unknown[] = [{ type: "data", key: "$layout[0].fleet", ok: true, data: { total: 7 } }];
  if (id !== undefined) {
    frames.push(
      failing.has(id)
        ? { type: "data", key: "machine", ok: false, error: { code: "not_found" } }
        : { type: "data", key: "machine", ok: true, data: { machine: { name: `${id}.lab` } } },
    );
  }
  frames.push({ type: "done" });
  return new Response(frames.map((frame) => `${JSON.stringify(frame)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
});

const disposers: (() => void)[] = [];

function mount(table: readonly ClientRoute[], views: Readonly<Record<string, RouterHistory>>) {
  const container = document.createElement("div");
  document.body.append(container);
  let router: Router | undefined;
  const Views = () => {
    router = useRouter();
    return Object.entries(views).map(([name, history]) => createComponent(RouterView, { name, history }));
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
  const text = (selector: string): string[] => [...container.querySelectorAll(selector)].map((node) => node.textContent);
  if (router === undefined) throw new Error("no router");
  return { router, dispose, text, container };
}

beforeEach(() => {
  transport.starts.length = 0;
  transport.stops.length = 0;
  failing.clear();
  hold = undefined;
  fetchData.mockClear();
});

afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
  flush();
  const leaked = transport.open();
  clearClientCapabilities();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete document.documentElement.dataset["hydrated"];
  Reflect.deleteProperty(globalThis, "_$HY");
  Reflect.deleteProperty(globalThis, "$R");
  if (leaked.length > 0) throw new Error(`still subscribed: ${leaked.join(", ")}`);
});

describe("hydrating a page with read adapters", () => {
  it("reuses the server's values, then subscribes once per document", async () => {
    window.history.replaceState(null, "", "/machines/m1?org=o1");
    vi.stubGlobal("fetch", fetchData);
    const parsed = new DOMParser().parseFromString(readFileSync(join(import.meta.dirname, "fixtures/live-app.html"), "utf8"), "text/html");
    document.body.replaceChildren(...parsed.body.children);
    for (const script of [...parsed.querySelectorAll("script:not([src])"), ...document.querySelectorAll("script:not([src])")]) {
      // The fixture is the router's own server output.
      // oxlint-disable-next-line typescript/no-implied-eval
      new Function(script.textContent)();
    }
    const machine = document.querySelector("p.machine");
    expect(machine?.textContent).toBe("ada sent");

    disposers.push(await hydrateApp({ routes }));
    // The first render shows what the server's did, title included.
    expect(document.querySelector("p.machine")).toBe(machine);
    expect(machine?.textContent).toBe("ada sent");
    await settle();
    expect(document.title).toBe("ada of 7");
    expect(fetchData).not.toHaveBeenCalled();
    expect(new Set(transport.starts)).toEqual(new Set([fleetOp("o1"), machineOp("m1")]));
    expect(transport.starts).toHaveLength(2);

    transport.push(machineOp("m1"), { machine: { name: "grace" } });
    transport.push(fleetOp("o1"), { total: 8 });
    await settle();
    expect(document.querySelector("p.machine")).toBe(machine);
    expect(machine?.textContent).toBe("grace live");
    expect(document.querySelector("p.fleet")?.textContent).toBe("8 live");
    expect(document.title).toBe("grace of 8");
  });
});

describe("a read adapter across navigations", () => {
  it("moves the page's subscription with its param and keeps the layout's", async () => {
    const page = createMemoryHistory(["/machines/m1?org=o1"]);
    const app = mount(routes, { page });
    await settle();
    expect(app.text("p.machine")).toEqual(["m1.lab sent"]);
    transport.push(fleetOp("o1"), { total: 9 });
    transport.push(machineOp("m1"), { machine: { name: "pushed" } });
    await settle();
    expect(app.text("p.machine")).toEqual(["pushed live"]);

    await page.push("/machines/m2?org=o1");
    await settle();
    expect(app.text("p.machine")).toEqual(["m2.lab sent"]);
    expect(app.text("p.fleet")).toEqual(["9 live"]);
    expect(transport.stops).toEqual([machineOp("m1")]);

    // Another page under the same layout.
    await page.push("/about?org=o1");
    await settle();
    expect(app.text("p.fleet")).toEqual(["9 live"]);
    expect(transport.open()).toEqual([fleetOp("o1")]);

    await page.push("/");
    await settle();
    expect(transport.open()).toEqual([]);
    expect(transport.starts).toHaveLength(3);
    expect(transport.stops).toHaveLength(3);
  });

  it("keeps both subscriptions when a query param no loader reads changes", async () => {
    const page = createMemoryHistory(["/machines/m1?org=o1"]);
    const app = mount(routes, { page });
    await settle();
    transport.push(machineOp("m1"), { machine: { name: "pushed" } });
    await page.push("/machines/m1?org=o1&tab=logs");
    await settle();
    expect(app.text("p.machine")).toEqual(["pushed live"]);
    expect(transport.starts).toHaveLength(2);

    await page.push("/machines/m1?org=o2&tab=logs");
    await settle();
    expect(transport.stops).toEqual([fleetOp("o1")]);
    expect(new Set(transport.open())).toEqual(new Set([fleetOp("o2"), machineOp("m1")]));
  });

  it("keeps the adapter and lets it hold its value through a revalidation", async () => {
    const app = mount(routes, { page: createMemoryHistory(["/machines/m1?org=o1"]) });
    await settle();
    let release: (() => void) | undefined;
    hold = new Promise((resolve) => (release = resolve));
    const done = app.router.revalidate();
    await settle();
    expect(app.text("p.machine")).toEqual(["m1.lab sent"]);
    release?.();
    await done;
    await settle();
    expect(app.text("p.machine")).toEqual(["m1.lab sent"]);
    expect(fetchData).toHaveBeenCalledTimes(2);
    expect(transport.starts).toHaveLength(2);
    expect(transport.stops).toEqual([]);
  });

  it("shares one stream between two views, until the last one leaves", async () => {
    const page = createMemoryHistory(["/machines/m1?org=o1"]);
    const peek = createMemoryHistory(["/machines/m1?org=o1"]);
    const app = mount(routes, { page, peek });
    await settle();
    expect(app.text("p.machine")).toEqual(["m1.lab sent", "m1.lab sent"]);
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(transport.starts).toHaveLength(2);

    await peek.push("/");
    await settle();
    expect(transport.stops).toEqual([]);
    transport.push(machineOp("m1"), { machine: { name: "pushed" } });
    await settle();
    expect(app.text("p.machine")).toEqual(["pushed live"]);

    app.dispose();
    flush();
    expect(transport.stops).toHaveLength(2);
  });

  it("doesn't run on a preload", async () => {
    const page = createMemoryHistory(["/"]);
    const app = mount(routes, { page });
    await app.router.cache.prefetch("/machines/m1?org=o1").result;
    await settle();
    expect(transport.starts).toEqual([]);
    await page.push("/machines/m1?org=o1");
    await settle();
    expect(app.text("p.machine")).toEqual(["m1.lab sent"]);
    // Once for "/", and once for the preload.
    expect(fetchData).toHaveBeenCalledTimes(2);
    expect(transport.starts).toHaveLength(2);
  });
});

describe("errors and a read adapter", () => {
  it("passes a loader's error to the adapter, which subscribes to nothing", async () => {
    failing.add("m1");
    const app = mount(routes, { page: createMemoryHistory(["/machines/m1?org=o1"]) });
    await settle();
    expect(app.text("p.machine")).toEqual(["gosolid[GS601]: not_found sent"]);
    expect(transport.starts).toEqual([fleetOp("o1")]);
  });

  it("reloads the failed key when error.tsx resets, whatever the adapter returns", async () => {
    failing.add("m1");
    // An interface with no status or retry of its own.
    const name = cap("graphql.run", { query: "machine", variables: { id: param("id") } }, (read) => () => {
      const error = read.error();
      if (error !== undefined) throw error;
      return JSON.stringify(read.data());
    });
    const route = defineRoute({ data: { machine: name } });
    let reset: (() => void) | undefined;
    const app = mount(
      [
        {
          id: "/machines/[id]",
          path: "/machines/{id}",
          errors: [
            {
              default: (props: RouteErrorProps) => {
                reset = props.reset;
                return "failed";
              },
            },
          ],
          page: { default: (props: { readonly data: { readonly machine: () => string | undefined } }) => [() => props.data.machine()], route },
        },
      ],
      { page: createMemoryHistory(["/machines/m1"]) },
    );
    await settle();
    expect(app.container.textContent).toBe("failed");
    failing.clear();
    reset?.();
    await settle();
    expect(app.container.textContent).toBe('{"machine":{"name":"m1.lab"}}');
    expect(fetchData).toHaveBeenCalledTimes(2);
  });

  it("keeps what an adapter throws inside the level that reads it", async () => {
    const route = defineRoute({
      data: {
        machine: cap("graphql.run", { query: "machine", variables: {} }, (): string => {
          throw new Error("no client");
        }),
      },
    });
    const app = mount(
      [
        {
          id: "/machines/[id]",
          path: "/machines/{id}",
          layouts: [{ default: (props: { readonly children?: JSX.Element }) => ["frame ", props.children] }],
          errors: [{ default: (props: RouteErrorProps) => (props.error instanceof Error ? props.error.message : "?") }],
          page: { default: (props: { readonly data: { readonly machine: string } }) => props.data.machine, route },
        },
      ],
      { page: createMemoryHistory(["/machines/m1"]) },
    );
    await settle();
    expect(app.container.textContent).toBe("frame no client");
  });
});

describe("a read adapter beside the capability's client hooks", () => {
  it("replaces the subscribe hook and leaves hydrate running", async () => {
    const subscribe = vi.fn<() => DataRead<unknown>>();
    const hydrate = vi.fn<(input: unknown, value: unknown) => void>();
    defineClientCapability("graphql.run", { subscribe, hydrate });
    mount(routes, { page: createMemoryHistory(["/machines/m1?org=o1"]) });
    await settle();
    expect(subscribe).not.toHaveBeenCalled();
    expect(hydrate).toHaveBeenCalledWith({ query: "machine", variables: { id: "m1" } }, { machine: { name: "m1.lab" } });
  });

  it("disposes the adapter's owner with the call", async () => {
    const cleaned: string[] = [];
    const route = defineRoute({
      data: {
        machine: cap("graphql.run", { query: "machine", variables: { id: param("id") } }, (read, { variables }) => {
          const [id] = createSignal(String(variables["id"]));
          onCleanup(() => cleaned.push(id()));
          return { text: () => `${id()} ${read.status()}` };
        }),
      },
    });
    const page = createMemoryHistory(["/machines/m1"]);
    const app = mount(
      [
        {
          id: "/machines/[id]",
          path: "/machines/{id}",
          page: { default: (props: { readonly data: { readonly machine: { text(): string } } }) => [() => props.data.machine.text()], route },
        },
      ],
      { page },
    );
    await settle();
    expect(app.container.textContent).toBe("m1 success");
    await page.push("/machines/m2");
    await settle();
    expect(app.container.textContent).toBe("m2 success");
    expect(cleaned).toEqual(["m1"]);
    app.dispose();
    flush();
    expect(cleaned).toEqual(["m1", "m2"]);
  });
});
