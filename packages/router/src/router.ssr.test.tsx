import { generateHydrationScript, renderToStream, renderToString, type JSX } from "@solidjs/web";
import { createComponent, createContext, Loading, Show, useContext } from "solid-js";
import * as v from "valibot";
import { describe, expect, it, vi } from "vitest";
import { call, defineRoute, param, type DataRead } from "./index.js";
import { appHead, routes as titledRoutes, titles } from "./fixtures/head-app.js";
import { HydrationApp } from "./fixtures/hydration-app.js";
import {
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  hideStackOverflow,
  isStackOverflow,
  Link,
  RouterProvider,
  RouterView,
  usePreload,
  useRouteMatches,
  useRouteMeta,
  type ClientRoute,
  type RouteErrorProps,
  type RouteModule,
} from "./router.js";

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

// A page whose links change the search of the location its view shows.
function Tabs() {
  return (
    <>
      <Link to="." search={(prev) => ({ ...prev, tab: "logs", empty: "" })} class="dot">
        logs
      </Link>
      <Link to="/machines/[id]" params={{ id: "m2" }} search={(prev) => ({ ...prev, tab: "logs" })} class="explicit">
        m2
      </Link>
    </>
  );
}

const page = (component: (props: never) => JSX.Element, route?: RouteModule["route"]): RouteModule =>
  route === undefined ? { default: component } : { default: component, route };

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: page(Home) },
  {
    id: "/machines/[id]",
    path: "/machines/{id}",
    layouts: [page(Layout)],
    page: page(MachinePage, { data: { summary: call("machine.get", { id: param("id") }) } }),
  },
];

// Error boundary routes: an error.tsx and a page that throws `error`.
const catcher: RouteModule = { default: (props: RouteErrorProps) => `caught ${props.error instanceof Error ? props.error.message : "?"}` };
const crashing = (error: Error): ClientRoute => ({
  id: "/",
  path: "/{$}",
  errors: [catcher],
  page: {
    default: () => {
      throw error;
    },
  },
});
const render = (route: ClientRoute): string =>
  renderToString(() => (
    <RouterProvider routes={[route]} cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}>
      <RouterView history={createMemoryHistory(["/"])} />
    </RouterProvider>
  ));

describe("error boundaries on the server", () => {
  it("renders error.tsx for a route's own error", () => {
    expect(render(crashing(new Error("boom")))).toContain("caught boom");
  });

  it("fails the render on a stack overflow instead of rendering error.tsx", () => {
    const overflow = new RangeError("Maximum call stack size exceeded");
    expect(() => render(crashing(overflow))).toThrow("Maximum call stack size exceeded");
  });

  it("fails the render on a stack overflow a production build of Solid hid", () => {
    const overflow = new RangeError("Maximum call stack size exceeded");
    const hidden = hideStackOverflow(overflow);
    expect(hidden).toMatchObject({ message: "Internal Server Error" });
    expect(hideStackOverflow(hidden)).toBe(hidden);
    expect(hideStackOverflow(new Error("boom"))).toBeUndefined();
    if (!(hidden instanceof Error)) throw new Error("not an error");
    expect(() => render(crashing(hidden))).toThrow("Maximum call stack size exceeded");
  });

  it("tells a stack overflow from other errors", () => {
    expect(isStackOverflow(new RangeError("Maximum call stack size exceeded"))).toBe(true);
    const internal = new Error("stack overflow");
    internal.name = "InternalError";
    expect(isStackOverflow(internal)).toBe(true);
    expect(isStackOverflow(new RangeError("Invalid array length"))).toBe(false);
    expect(isStackOverflow(new Error("Maximum call stack size exceeded"))).toBe(false);
    expect(isStackOverflow("Maximum call stack size exceeded")).toBe(false);
  });
});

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

  it("renders preloading links without loading anything", async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>();
    const chunk = vi.fn<() => Promise<RouteModule>>(() => Promise.resolve(page(MachinePage)));
    const lazy: readonly ClientRoute[] = [{ id: "/", path: "/{$}", page: page(Home) }, { id: "/machines/[id]", path: "/machines/{id}", page: chunk }];
    let preloaded: Promise<void> | undefined;
    function Preloads() {
      const preload = usePreload();
      preloaded = preload("/machines/[id]", { params: { id: "m2" } });
      return (
        <>
          <Link to="/machines/[id]" params={{ id: "m1" }} preload="viewport" class="seen">
            seen
          </Link>
          <Link to="/machines/[id]" params={{ id: "m3" }} preload="chunks" preloadDelay={0}>
            chunks
          </Link>
        </>
      );
    }
    const html = renderToString(() => (
      <RouterProvider routes={lazy} cache={createSharedDataCache({ fetch })} defaultPreload="intent">
        <Preloads />
      </RouterProvider>
    ));
    expect(html).toMatch(/<a[^>]*href="\/machines\/m1"[^>]*>seen<\/a>/);
    expect(html).toMatch(/<a[^>]*href="\/machines\/m3"[^>]*>chunks<\/a>/);
    await preloaded;
    expect(fetch).not.toHaveBeenCalled();
    expect(chunk).not.toHaveBeenCalled();
  });

  it("renders links as anchors with their href", () => {
    const html = renderToString(() => (
      <RouterProvider routes={routes}>
        <RouterView history={createMemoryHistory(["/"])} />
      </RouterProvider>
    ));
    expect(html).toMatch(/<a[^>]*href="\/machines\/m1"[^>]*>m1<\/a>/);
  });

  it("renders . links and search updaters from each view's location", () => {
    const tabRoutes: readonly ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", page: page(Tabs) }];
    const html = renderToString(() => (
      <RouterProvider routes={tabRoutes} cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}>
        <RouterView history={createMemoryHistory(["/machines/m1?utm=x&tab=overview#top"])} />
        <RouterView name="peek" history={createMemoryHistory(["/machines/m3?page=2"])} skipLayout />
      </RouterProvider>
    ));
    const hrefs = [...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*class="(\w+)"|<a[^>]*class="(\w+)"[^>]*href="([^"]*)"/g)].map((m) => `${m[2] ?? m[3]} ${m[1] ?? m[4]}`);
    expect(hrefs).toEqual([
      "dot /machines/m1?utm=x&amp;tab=logs",
      "explicit /machines/m2?utm=x&amp;tab=logs",
      "dot /machines/m3?page=2&amp;tab=logs",
      "explicit /machines/m2?page=2&amp;tab=logs",
    ]);
  });

  it("reads dates and a one-item array from the URL, and links with both", () => {
    const search = v.object({ from: v.optional(v.pipe(v.string(), v.toDate())), tag: v.optional(v.array(v.string()), []) });
    const Report = (props: { readonly search: () => v.InferOutput<typeof search> }) => (
      <>
        <p>{[props.search().tag.length, props.search().tag.join(), props.search().from?.toISOString()].join(" ")}</p>
        <Link to="." search={(prev) => ({ ...prev, page: 2 })}>
          next
        </Link>
        <Link to="." search={{ from: new Date("2026-02-01"), tag: ["blue"] }}>
          february
        </Link>
      </>
    );
    const html = renderToString(() => (
      <RouterProvider
        routes={[{ id: "/report", path: "/report", page: page(Report, { search }) }]}
        cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}
      >
        <RouterView history={createMemoryHistory(["/report?from=2026-01-15&tag=red"])} />
      </RouterProvider>
    ));
    expect(html).toContain("1 red 2026-01-15T00:00:00.000Z");
    expect(html).toContain('href="/report?from=2026-01-15&amp;tag=red&amp;page=2"');
    expect(html).toContain('href="/report?from=2026-02-01T00%3A00%3A00.000Z&amp;tag=blue"');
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

// The page at `url`, with a view over its ?p= in an <aside>.
function renderWithDrawer(url: string): string {
  const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
  cache.seed("/machines/m1", { summary: { id: "m1", hostname: "m1.lab" } });
  const parent = createMemoryHistory([url]);
  return renderToString(() => (
    <RouterProvider routes={routes} cache={cache} history={parent}>
      <RouterView />
      <aside>
        <RouterView name="secondary" history={createQueryViewHistory(parent, "p")} skipLayout />
      </aside>
    </RouterProvider>
  ));
}

describe("a query view on the server", () => {

  it("renders the view at the param's path beside the page", () => {
    const html = renderWithDrawer("/?q=1&p=/machines/m1%3Ftab%3Dlogs");
    expect(html).toContain('href="/machines/m1"');
    expect(html).toMatch(/<aside[^>]*>.*light.*m1.*m1\.lab.*<\/aside>/s);
  });

  it("renders nothing for it without the param, or with an unsafe one", () => {
    expect(renderWithDrawer("/?q=1")).toMatch(/<aside[^>]*><\/aside>/);
    expect(renderWithDrawer("/?p=//evil.example")).toMatch(/<aside[^>]*><\/aside>/);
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
        data: { summary: call("machine.get", { id: param("id") }) },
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
    expect(head).toMatch(/<meta[^>]*name="description"[^>]*content="A &lt;machine>"[^>]*data-gosolid-head/);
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
    expect(html).toContain("gosolid:context");
    expect(html).toContain("ada");
    expect(html).toContain("gosolid:data:/machines/m1");
    expect(html).toContain("m1.lab");
  });

  it("sends nothing for a path whose data is still missing", () => {
    const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
    const { html } = renderApp(() => <RouterView history={createMemoryHistory(["/machines/m2"])} />, cache);
    expect(html).not.toContain("gosolid:data:");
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

/** A promise and the function that resolves it. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  const box: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((done) => {
    box.resolve = done;
  });
  return { promise, resolve: (value) => box.resolve?.(value) };
}

// The HTML without Solid's marker comments.
const text = (html: string): string => html.replaceAll(/<!--.*?-->/g, "");

describe("streaming data on the server", () => {
  interface StreamProps {
    readonly data: {
      readonly summary: DataRead<{ readonly hostname: string }>;
      readonly metrics: DataRead<{ readonly cpu: number }>;
    };
  }

  function StreamPage(props: StreamProps) {
    return (
      <section>
        <h1>{props.data.summary.data()?.hostname}</h1>
        <Loading fallback={<p>metrics loading</p>}>
          <Show when={props.data.metrics.data()} fallback={<p>no metrics</p>}>
            {(m) => <p>cpu {m().cpu}</p>}
          </Show>
        </Loading>
      </section>
    );
  }

  const streamRoutes: readonly ClientRoute[] = [
    {
      id: "/machines/[id]",
      path: "/machines/{id}",
      page: page(StreamPage, {
        data: { summary: call("machine.get", { id: param("id") }), metrics: call("machine.get", { id: param("id") }) },
      }),
    },
  ];

  function streamApp(cache: ReturnType<typeof createSharedDataCache>) {
    const chunks: string[] = [];
    const done = new Promise<string>((resolve) => {
      renderToStream(() => (
        <RouterProvider routes={streamRoutes} cache={cache}>
          <RouterView history={createMemoryHistory(["/machines/m1"])} />
        </RouterProvider>
      )).pipe({ write: (chunk) => chunks.push(chunk), end: () => resolve(chunks.join("")) });
    });
    return { chunks, done };
  }

  it("holds the shell for a read outside <Loading> and streams the one inside it", async () => {
    const fetch = vi.fn<(url: string) => Promise<Response>>();
    const cache = createSharedDataCache({ fetch });
    const { promise: metrics, resolve: finish } = deferred<{ cpu: number }>();
    cache.stream("/machines/m1", { summary: Promise.resolve({ id: "m1", hostname: "m1.lab" }), metrics });
    const { chunks, done } = streamApp(cache);
    await vi.waitFor(() => expect(chunks.join("")).toContain("metrics loading"));
    const shell = chunks.join("");
    expect(shell).toContain("m1.lab");
    expect(text(shell)).not.toContain("cpu 42");
    finish({ cpu: 42 });
    const html = await done;
    expect(text(html)).toContain("cpu 42");
    // The handoff went out as a promise and settled with every key.
    expect(html).toContain("gosolid:data:/machines/m1");
    expect(html).toMatch(/summary:\$R\[\d+\],metrics:\$R\[\d+\]=\{cpu:42\}/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders a failed key as never loaded and rejects the handoff", async () => {
    const cache = createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() });
    cache.stream("/machines/m1", {
      summary: Promise.resolve({ id: "m1", hostname: "m1.lab" }),
      metrics: Promise.reject(new Error("loader_failed")),
    });
    const html = await streamApp(cache).done;
    expect(html).toContain("m1.lab");
    expect(text(html)).toContain("no metrics");
    expect(html).toContain("gosolid:data:/machines/m1");
  });
});

// A layout that frames every page with the page's meta.
function Frame(props: { readonly children: JSX.Element }) {
  const meta = useRouteMeta();
  const matches = useRouteMatches();
  return (
    <section data-width={meta().frame?.width}>
      <h2>{meta().frame?.title}</h2>
      <p>{meta().frame?.description}</p>
      <small>{matches().map((match) => match.id).join(",")}</small>
      {props.children}
    </section>
  );
}

describe("route meta on the server", () => {
  const metaRoutes: readonly ClientRoute[] = [
    {
      id: "/login",
      path: "/login",
      layouts: [page(Frame, defineRoute({ meta: { frame: { title: "Account", width: "md" } } }))],
      layoutIds: ["src/routes/(auth)/layout.tsx"],
      page: page(() => <form />, defineRoute({ meta: { frame: { title: "Sign in", description: "Use your work email", width: "sm" } } })),
    },
  ];
  const app = () => (
    <RouterProvider routes={metaRoutes} cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}>
      <RouterView history={createMemoryHistory(["/login"])} />
    </RouterProvider>
  );

  it("renders a layout's frame from the page's meta with renderToString", () => {
    const html = renderToString(app);
    expect(html).toContain('data-width="sm"');
    expect(text(html)).toContain("Sign in");
    expect(text(html)).toContain("Use your work email");
    expect(text(html)).toContain("src/routes/(auth)/layout.tsx,/login");
  });

  it("renders the same frame with renderToStream", async () => {
    const html = await new Promise<string>((resolve) => {
      const chunks: string[] = [];
      renderToStream(app).pipe({ write: (chunk) => chunks.push(chunk), end: () => resolve(chunks.join("")) });
    });
    expect(html).toContain('data-width="sm"');
    expect(text(html)).toContain("Sign in");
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

function Nav() {
  return (
    <nav>
      <Link to="/" id="home" activeClass="on" inactiveClass="off">
        home
      </Link>
      <Link to="/machines/[id]" params={{ id: "m1" }} id="m1" class="nav" activeClass="on">
        m1
      </Link>
    </nav>
  );
}

describe("layout heads and active links on the server", () => {
  const brand = page((props: { readonly children: JSX.Element }) => <main>{props.children}</main>, {
    head: () => ({ titleTemplate: "%s | Acme", links: [{ rel: "icon", href: "/favicon.svg" }] }),
  });
  const navRoutes: readonly ClientRoute[] = [
    {
      id: "/machines/[id]",
      path: "/machines/{id}",
      layouts: [brand],
      page: page(Nav, { head: () => ({ title: "m1", links: [{ rel: "canonical", href: "https://acme.test/machines/m1" }] }) }),
    },
  ];

  it("renders the templated title, links and the active link's state", () => {
    const html = renderToString(() => (
      <html>
        <head />
        <body>
          <RouterProvider routes={navRoutes} cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}>
            <RouterView history={createMemoryHistory(["/machines/m1"])} />
          </RouterProvider>
        </body>
      </html>
    ));
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toMatch(/<title[^>]*>m1 \| Acme<\/title>/);
    expect(head).toMatch(/<link[^>]*rel="icon"[^>]*href="\/favicon.svg"[^>]*data-gosolid-head/);
    expect(head).toMatch(/<link[^>]*rel="canonical"[^>]*href="https:\/\/acme.test\/machines\/m1"[^>]*data-gosolid-head/);
    const m1 = /<a[^>]*id="m1"[^>]*>/.exec(html)?.[0] ?? "";
    expect(m1).toContain('aria-current="page"');
    expect(m1).toContain("data-active");
    expect(m1).toMatch(/class="nav on"/);
    const home = /<a[^>]*id="home"[^>]*>/.exec(html)?.[0] ?? "";
    expect(home).not.toContain("aria-current");
    expect(home).not.toContain("data-active");
    expect(home).toMatch(/class="off"/);
  });
});

describe("title templates on the server", () => {
  it.each(titles)("renders %s with the title %j", (path, title) => {
    const html = renderToString(() => (
      <html>
        <head />
        <body>
          <RouterProvider routes={titledRoutes} head={appHead} cache={createSharedDataCache({ fetch: vi.fn<(url: string) => Promise<Response>>() })}>
            <RouterView history={createMemoryHistory([path])} />
          </RouterProvider>
        </body>
      </html>
    ));
    const head = html.slice(0, html.indexOf("</head>"));
    expect(/<title[^>]*>([^<]*)<\/title>/.exec(head)?.[1]).toBe(title);
  });
});
