// @vitest-environment jsdom
// What a view does when the session runs out after the page loaded: a
// retry, a revalidation or a dev server restart that ends in a redirect or
// status frame moves or stops the view the way a navigation would, and the
// app's onRedirect and onStatus see each one.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { call, defineRoute, param, type DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useRouter,
  type ClientRoute,
  type Router,
  type RouterHistory,
  type SharedDataCache,
} from "./router.js";

function ndjson(lines: readonly unknown[]): Response {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

type Summary = DataRead<{ readonly hostname: string }>;

const captured: { summary?: Summary | undefined; router?: Router | undefined } = {};

function MachinePage(props: { readonly data: { readonly summary: Summary } }): JSX.Element {
  captured.summary = props.data.summary;
  captured.router = useRouter();
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
  return createComponent(
    Tag,
    merge(
      { component: "p", class: "machine" },
      {
        get children() {
          return props.data.summary.data()?.hostname ?? "loading";
        },
      },
    ),
  );
}

const routes: readonly ClientRoute[] = [
  { id: "/login", path: "/login", page: { default: () => "sign in" } },
  {
    id: "/machines/[id]",
    path: "/machines/{id}",
    page: { default: MachinePage, route: defineRoute({ data: { summary: call("machine.get", { id: param("id") }) } }) },
  },
];

/**
 * Serves the machine until `session` changes: "redirect" answers every later
 * machine load with a redirect frame to /login, and "401" with a status
 * frame. Other paths have no data.
 */
function sessionFetch() {
  const state = { session: "ok" as "ok" | "redirect" | "401" };
  const fetch = vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    if (!path.startsWith("/machines/")) return ndjson([{ type: "done" }]);
    if (state.session === "redirect") return ndjson([{ type: "redirect", location: `/login?next=${encodeURIComponent(path)}` }]);
    if (state.session === "401") return ndjson([{ type: "status", status: 401 }]);
    return ndjson([{ type: "data", key: "summary", ok: true, data: { hostname: path.split("/").pop() } }, { type: "done" }]);
  });
  return { fetch, state };
}

interface Hooks {
  readonly onRedirect?: (location: string, path: string) => void;
  readonly onStatus?: (status: number, path: string) => void;
}

function mount(history: RouterHistory, cache: SharedDataCache, hooks: Hooks = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        onRedirect: hooks.onRedirect,
        onStatus: hooks.onStatus,
        get children() {
          return createComponent(RouterView, { history });
        },
      }),
    container,
  );
  return {
    text: () => container.textContent,
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

afterEach(() => {
  captured.summary = undefined;
  captured.router = undefined;
  document.body.replaceChildren();
});

describe("expired session", () => {
  it("follows a redirect a retry ends in", async () => {
    const { fetch, state } = sessionFetch();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }));
    await settle();
    expect(view.text()).toBe("m1");

    state.session = "redirect";
    captured.summary?.retry();
    await settle();
    expect(`${history.location().pathname}${history.location().search}`).toBe("/login?next=%2Fmachines%2Fm1");
    expect(view.text()).toBe("sign in");
    view.dispose();
  });

  it("hands a retry's redirect to onRedirect, which keeps the view in place", async () => {
    const { fetch, state } = sessionFetch();
    const onRedirect = vi.fn<(location: string, path: string) => void>();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }), { onRedirect });
    await settle();

    state.session = "redirect";
    captured.summary?.retry();
    await settle();
    expect(onRedirect).toHaveBeenCalledExactlyOnceWith("/login?next=%2Fmachines%2Fm1", "/machines/m1");
    expect(history.location().pathname).toBe("/machines/m1");
    view.dispose();
  });

  it("shows the status a retry ends in and reports it to onStatus", async () => {
    const { fetch, state } = sessionFetch();
    const onStatus = vi.fn<(status: number, path: string) => void>();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }), { onStatus });
    await settle();

    state.session = "401";
    captured.summary?.retry();
    await settle();
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(401, "/machines/m1");
    expect(view.text()).toBe("The server answered 401.");
    expect(history.location().pathname).toBe("/machines/m1");
    view.dispose();
  });

  it("hands a revalidation's redirect to onRedirect", async () => {
    const { fetch, state } = sessionFetch();
    const onRedirect = vi.fn<(location: string, path: string) => void>();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }), { onRedirect });
    await settle();

    state.session = "redirect";
    await captured.router?.revalidate();
    await settle();
    expect(onRedirect).toHaveBeenCalledExactlyOnceWith("/login?next=%2Fmachines%2Fm1", "/machines/m1");
    expect(history.location().pathname).toBe("/machines/m1");
    view.dispose();
  });

  it("reports a revalidation's status to onStatus once", async () => {
    const { fetch, state } = sessionFetch();
    const onStatus = vi.fn<(status: number, path: string) => void>();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }), { onStatus });
    await settle();

    state.session = "401";
    await captured.router?.revalidate();
    await settle();
    expect(onStatus).toHaveBeenCalledExactlyOnceWith(401, "/machines/m1");
    expect(view.text()).toBe("The server answered 401.");
    view.dispose();
  });

  it("follows a redirect after a dev server restart reloads the page's data", async () => {
    const { fetch, state } = sessionFetch();
    const cache = createSharedDataCache({ fetch });
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, cache);
    await settle();

    state.session = "redirect";
    cache.refresh();
    await settle();
    expect(history.location().pathname).toBe("/login");
    view.dispose();
  });

  it("ignores a retry of a page the view already left", async () => {
    const { fetch, state } = sessionFetch();
    const onRedirect = vi.fn<(location: string, path: string) => void>();
    const history = createMemoryHistory(["/machines/m1"]);
    const view = mount(history, createSharedDataCache({ fetch }), { onRedirect });
    await settle();
    const stale = captured.summary;

    await history.push("/machines/m2");
    await settle();
    expect(view.text()).toBe("m2");
    state.session = "redirect";
    stale?.retry();
    await settle();
    expect(onRedirect).not.toHaveBeenCalled();
    view.dispose();
  });
});
