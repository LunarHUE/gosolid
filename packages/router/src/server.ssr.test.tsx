import type { JSX } from "@solidjs/web";
import { describe, expect, it } from "vitest";
import type { ClientRoute, RouteModule } from "./router.js";
import { createServerEntry, Head, Outlet, Scripts, type ClientAssets, type RenderRequest, type ServerHost } from "./server.js";
import { cap, defineData, param, search, type JsonValue } from "./index.js";
import type { Machine } from "./fixtures/app.js";

const machine: RouteModule = {
  default: (props: { readonly data: { readonly summary: { data(): Machine | undefined } } }) => <h1 class="hostname">{props.data.summary.data()?.hostname}</h1>,
  data: defineData({ summary: cap("machine.get", { id: param("id") }) }),
  head: () => ({ title: "Machine" }),
};

const layout: RouteModule = { default: (props: { readonly children?: JSX.Element }) => <main>{props.children}</main> };

const routes: readonly ClientRoute[] = [
  { id: "/machines/[id]", path: "/machines/{id}", layouts: [() => Promise.resolve(layout)], page: () => Promise.resolve(machine) },
  { id: "not-found", path: "/_not-found", page: { default: () => <p class="missing">Nothing here.</p> } },
];

const assets: ClientAssets = {
  entry: "/_client/assets/entry-client-abc.js",
  scripts: [],
  css: ["/_client/assets/entry-abc.css"],
  modulepreload: ["/_client/assets/entry-client-abc.js", "/_client/assets/web-abc.js"],
  routes: { "/machines/[id]": { css: [], modulepreload: ["/_client/assets/page-abc.js"] } },
};

function host(): { host: ServerHost; html: Promise<string>; fetches: [string, JsonValue][] } {
  let out = "";
  const fetches: [string, JsonValue][] = [];
  const done: { resolve?: (html: string) => void; reject?: (error: unknown) => void } = {};
  const html = new Promise<string>((resolve, reject) => Object.assign(done, { resolve, reject }));
  return {
    fetches,
    html,
    host: {
      __hostWrite: (chunk) => {
        out += chunk;
      },
      __hostDone: (error) => (error === undefined ? done.resolve?.(out) : done.reject?.(error)),
      __goFetch: (name, input) => {
        fetches.push([name, input]);
        return Promise.resolve({ id: "m1", hostname: "m1.lab" });
      },
    },
  };
}

function Root(): JSX.Element {
  return (
    <html lang="fr">
      <head>
        <Head />
        <meta name="theme" content="dark" />
      </head>
      <body class="custom">
        <Outlet />
        <Scripts />
      </body>
    </html>
  );
}

const App = (): JSX.Element => <p class="app">from app.tsx</p>;

const request = (path: string): RenderRequest => ({ url: path, buildId: "b1", views: [{ name: "page", path }] });

describe("createServerEntry", () => {
  it("installs __render and streams a standards-mode page with preload links", async () => {
    const h = host();
    const render = createServerEntry({ routes, assets, host: h.host });
    expect(h.host["__render"]).toBe(render);
    render(request("/machines/m1"));
    const html = await h.html;
    expect(html.startsWith("<!DOCTYPE html><html")).toBe(true);
    expect(h.fetches).toEqual([["machine.get", { id: "m1" }]]);
    expect(html).toContain('<meta name="solidgo-build-id" content="b1"');
    expect(html).toContain('<link rel="stylesheet" href="/_client/assets/entry-abc.css"');
    for (const chunk of ["entry-client-abc.js", "web-abc.js", "page-abc.js"]) {
      expect(html).toContain(`<link rel="modulepreload" href="/_client/assets/${chunk}"`);
    }
    expect(html).toContain('<script type="module" src="/_client/assets/entry-client-abc.js"></script>');
    expect(html).toMatch(/<title[^>]*>Machine<\/title>/);
    expect(html).toMatch(/<div id="app"><main[^>]*><h1[^>]*class="hostname"[^>]*>m1\.lab<\/h1><\/main><\/div>/);
  });

  it("loads each layout's data with the page's, reads the query, and gives each its own keys", async () => {
    const h = host();
    const orgLayout: RouteModule = {
      default: (props: { readonly data: { readonly org: { data(): Machine | undefined } }; readonly children?: JSX.Element }) => (
        <section class="org" data-keys={Object.keys(props.data).join(",")}>
          {props.data.org.data()?.hostname}
          {props.children}
        </section>
      ),
      data: defineData({ org: cap("machine.get", { id: search("org") }) }),
    };
    const list: RouteModule = {
      default: (props: { readonly data: { readonly [key: string]: unknown } }) => <p class="keys">{Object.keys(props.data).join(",")}</p>,
      data: defineData({ list: cap("machine.search", { q: search("q"), page: param("id"), limit: 5 }) }),
    };
    const table: readonly ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", layouts: [layout, orgLayout], page: list }];
    createServerEntry({ routes: table, assets, host: h.host })(request("/machines/m1?q=gpu&org=o1&tab=logs"));
    const html = await h.html;
    expect(h.fetches).toEqual([
      ["machine.get", { id: "o1" }],
      ["machine.search", { q: "gpu", page: "m1", limit: 5 }],
    ]);
    expect(html).toMatch(/<section[^>]*data-keys="org"[^>]*>(<!--\$-->)?m1\.lab/);
    expect(html).toMatch(/<p[^>]*class="keys"[^>]*>list<\/p>/);
    // The client finds the values under the path plus the params the data reads.
    expect(html).toContain('"solidgo:data:/machines/m1?org=o1&q=gpu"');
    expect(html).toContain('"$layout[1].org"');
  });

  it("renders the not-found route for a path nothing matches", async () => {
    const h = host();
    createServerEntry({ routes, assets, host: h.host })(request("/nope"));
    const html = await h.html;
    expect(html).toContain("Nothing here.");
    expect(h.fetches).toEqual([]);
  });

  it("loads the layout data of the not-found route", async () => {
    const h = host();
    const site: RouteModule = {
      default: (props: { readonly data: { readonly site: { data(): Machine | undefined } }; readonly children?: JSX.Element }) => (
        <section class="site">
          {props.data.site.data()?.hostname}
          {props.children}
        </section>
      ),
      data: defineData({ site: cap("machine.get", { id: "home" }) }),
    };
    const table: readonly ClientRoute[] = [
      { id: "not-found", path: "/_not-found", layouts: [site], page: { default: () => <p class="missing">Nothing here.</p> } },
    ];
    createServerEntry({ routes: table, assets, host: h.host })(request("/nope"));
    const html = await h.html;
    expect(h.fetches).toEqual([["machine.get", { id: "home" }]]);
    expect(html).toMatch(/<section[^>]*class="site"[^>]*>(<!--\$-->)?m1\.lab/);
    expect(html).toContain("Nothing here.");
  });

  it("renders the app's own root and app", async () => {
    const h = host();
    createServerEntry({ routes, assets: { ...assets, scripts: ["/@vite/client"] }, root: Root, app: App, host: h.host })(request("/machines/m1"));
    const html = await h.html;
    expect(html).toContain('<html lang="fr"');
    expect(html).toContain('<meta name="theme" content="dark"');
    expect(html).toContain("from app.tsx");
    expect(html.indexOf('src="/@vite/client"')).toBeLessThan(html.indexOf('src="/_client/assets/entry-client-abc.js"'));
  });

  it("hands a failed render to __hostDone", async () => {
    const h = host();
    const broken: ClientRoute = { id: "/", path: "/", page: () => Promise.reject(new Error("no chunk")) };
    createServerEntry({ routes: [broken], assets, host: h.host })(request("/"));
    await expect(h.html).rejects.toThrow("no chunk");
  });
});
