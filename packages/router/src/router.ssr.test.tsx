import { renderToString, type JSX } from "@solidjs/web";
import { createContext, useContext } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { cap, createMemoryHistory, defineData, param, type DataRead } from "./index.js";
import { createSharedDataCache, Link, RouterProvider, RouterView, type ClientRoute, type RouteModule } from "./router.js";

const Theme = createContext("light");

function Layout(props: { readonly children: JSX.Element }) {
  return (
    <Theme value="dark">
      <main>{props.children}</main>
    </Theme>
  );
}

function MachinePage(props: { readonly params: { readonly id: string }; readonly data: { readonly summary: DataRead<{ readonly hostname: string }> } }) {
  const theme = useContext(Theme);
  return (
    <h1>
      {theme} {props.params.id} {props.data.summary.data()?.hostname ?? "loading"}
    </h1>
  );
}

function Home() {
  return (
    <Link to="/machines/[id]" params={{ id: "m1" }} class="to-m1">
      m1
    </Link>
  );
}

const page = (component: (props: never) => JSX.Element, extra: Partial<RouteModule> = {}): RouteModule => ({ default: component, ...extra });

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: page(Home) },
  {
    id: "/machines/[id]",
    path: "/machines/{id}",
    layouts: [page(Layout)],
    page: page(MachinePage, { data: defineData({ summary: cap("machine.get", { id: param("id") }) }) }),
  },
];

describe("router on the server", () => {
  it("renders the layout chain and page from seeded data, without fetching", () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>();
    const cache = createSharedDataCache({ fetch });
    cache.seed("/machines/m1", { summary: { id: "m1", hostname: "m1.lab" } });
    const html = renderToString(() => (
      <RouterProvider routes={routes} cache={cache}>
        <RouterView history={createMemoryHistory(["/machines/m1"])} />
      </RouterProvider>
    ));
    expect(html).toContain("<main");
    expect(html).toMatch(/dark.*m1.*m1\.lab/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders a pending read when nothing was seeded", () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>();
    const html = renderToString(() => (
      <RouterProvider routes={routes} cache={createSharedDataCache({ fetch })}>
        <RouterView history={createMemoryHistory(["/machines/m2"])} />
      </RouterProvider>
    ));
    expect(html).toContain("loading");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders links as anchors with their href", () => {
    const html = renderToString(() => (
      <RouterProvider routes={routes}>
        <RouterView history={createMemoryHistory(["/"])} />
      </RouterProvider>
    ));
    expect(html).toMatch(/<a[^>]*href="\/machines\/m1"[^>]*>m1<\/a>/);
  });

  it("renders two views side by side", () => {
    const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
    cache.seed("/machines/m1", { summary: { id: "m1", hostname: "m1.lab" } });
    const html = renderToString(() => (
      <RouterProvider routes={routes} cache={cache}>
        <RouterView history={createMemoryHistory(["/"])} />
        <RouterView name="peek" history={createMemoryHistory(["/machines/m1"])} skipLayout />
      </RouterProvider>
    ));
    expect(html).toContain('href="/machines/m1"');
    expect(html).toMatch(/light.*m1.*m1\.lab/);
    expect(html).not.toContain("<main");
  });
});
