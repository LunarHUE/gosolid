import { generateHydrationScript, renderToString, type JSX } from "@solidjs/web";
import { createComponent, createContext, useContext } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { cap, createMemoryHistory, defineData, param, type DataRead } from "./index.js";
import { HydrationApp } from "./fixtures/hydration-app.js";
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

function seeded() {
  const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
  cache.seed("/machines/m1", { summary: { id: "m1", hostname: "m1.lab" } });
  return cache;
}

describe("head and hydration on the server", () => {
  const headRoutes: readonly ClientRoute[] = [
    {
      id: "/machines/[id]",
      path: "/machines/{id}",
      page: page(MachinePage, {
        data: defineData({ summary: cap("machine.get", { id: param("id") }) }),
        head: (props: { readonly data: { readonly summary: DataRead<{ readonly hostname: string }> } }) => ({
          title: props.data.summary.data()?.hostname ?? "Machine",
          meta: [{ name: "description", content: "A <machine>" }],
        }),
      }),
    },
    { id: "/", path: "/{$}", page: page(Home, { head: () => ({ title: "Home", meta: [{ property: "og:title", content: "Home" }] }) }) },
  ];

  // Renders a whole document, as an app's server entry does, and splits off its <head>.
  function renderApp(views: () => JSX.Element, cache = seeded()): { html: string; head: string } {
    const html = renderToString(() => (
      <html>
        <head>
          <meta name="author" content="app" />
        </head>
        <body>
          <RouterProvider routes={headRoutes} cache={cache} context={{ auth: { viewer: "ada" } }}>
            {views()}
          </RouterProvider>
        </body>
      </html>
    ));
    return { html, head: html.slice(0, html.indexOf("</head>")) };
  }

  it("renders the page's title and managed meta into <head>", () => {
    const { head } = renderApp(() => <RouterView history={createMemoryHistory(["/machines/m1"])} />);
    expect(head).toMatch(/<title[^>]*>m1\.lab<\/title>/);
    expect(head).toMatch(/<meta name="author" content="app">/);
    expect(head).toMatch(/<meta[^>]*name="description"[^>]*content="A &lt;machine>"[^>]*data-solidgo-head/);
  });

  it("lets the page view own <head> when a peek renders beside it", () => {
    const { head } = renderApp(() => (
      <>
        <RouterView history={createMemoryHistory(["/"])} />
        <RouterView name="peek" history={createMemoryHistory(["/machines/m1"])} skipLayout />
      </>
    ));
    expect(head).toMatch(/<title[^>]*>Home<\/title>/);
    expect(head).toContain('property="og:title"');
    expect(head).not.toContain("m1.lab");
    expect(head).not.toContain("description");
  });

  it("sends the context and each fully loaded path's data to the client", () => {
    const { html } = renderApp(() => <RouterView history={createMemoryHistory(["/machines/m1"])} />);
    expect(html).toContain("solidgo:context");
    expect(html).toContain("ada");
    expect(html).toContain("solidgo:data:/machines/m1");
    expect(html).toContain("m1.lab");
  });

  it("sends nothing for a path whose data is still missing", () => {
    const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
    const { html } = renderApp(() => <RouterView history={createMemoryHistory(["/machines/m2"])} />, cache);
    expect(html).not.toContain("solidgo:data:");
  });
});

describe("rendering in QuickJS", () => {
  it("renders without URL or URLSearchParams, as in QuickJS", () => {
    const url = globalThis.URL;
    const params = globalThis.URLSearchParams;
    Reflect.deleteProperty(globalThis, "URL");
    Reflect.deleteProperty(globalThis, "URLSearchParams");
    try {
      const html = renderToString(() => (
        <RouterProvider routes={routes} cache={seeded()}>
          <RouterView history={createMemoryHistory(["/machines/m1?tab=logs#top"])} />
          <Link to="/machines/[id]" params={{ id: "m2" }} search={{ tab: "logs" }}>
            m2
          </Link>
        </RouterProvider>
      ));
      expect(html).toMatch(/dark.*m1.*m1\.lab/);
      expect(html).toContain('href="/machines/m2?tab=logs"');
    } finally {
      globalThis.URL = url;
      globalThis.URLSearchParams = params;
    }
  });
});

describe("hydration fixture", () => {
  it("writes the page hydration.test.ts adopts", async () => {
    const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
    cache.seed("/machines/m1", { summary: { id: "m1", hostname: "m1.lab" } });
    const body = renderToString(() => createComponent(HydrationApp, { cache, path: "/machines/m1", context: { auth: { viewer: "ada" } } }));
    await expect(`${generateHydrationScript()}\n<div id="app">${body}</div>\n`).toMatchFileSnapshot("./fixtures/hydration.html");
  });
});
