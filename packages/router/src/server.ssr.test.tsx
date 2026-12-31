import { runInNewContext } from "node:vm";
import { Dynamic, type JSX } from "@solidjs/web";
import type { Component } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, Link, RouterView, Head as RouterHead, Scripts as RouterScripts, type ClientRoute, type RouteModule } from "./router.js";
import { createServerEntry, Head, type ClientAssets, type DocumentProps, type RenderRequest, type ServerHost } from "./server.js";
import { buildHref, call, param, query, type JsonValue } from "./index.js";
import type { Machine } from "./fixtures/app.js";
import { ROUTE_PATHS } from "./match.js";

const machine: RouteModule = {
  default: (props: { readonly data: { readonly summary: { data(): Machine | undefined } } }) => <h1 class="hostname">{props.data.summary.data()?.hostname}</h1>,
  route: { data: { summary: call("machine.get", { id: param("id") }) }, head: { title: "Machine" } },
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

function host(data: JsonValue = { id: "m1", hostname: "m1.lab" }): { host: ServerHost; html: Promise<string>; fetches: [number, string][] } {
  let out = "";
  const fetches: [number, string][] = [];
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
      __goFetch: (view, key) => {
        fetches.push([view, key]);
        return Promise.resolve(data);
      },
    },
  };
}

function Document(props: DocumentProps): JSX.Element {
  return (
    <html lang="fr">
      <head>
        <Head />
        <meta name="theme" content="dark" />
        {props.nonce && <script nonce={props.nonce} src="/custom.js" />}
      </head>
      <body class="custom">{props.children}</body>
    </html>
  );
}

// A root layout with a secondary view below the page.
const shell: RouteModule = {
  default: (props: { readonly children?: JSX.Element }) => (
    <>
      <header class="top">top</header>
      <main>{props.children}</main>
      <aside>
        <RouterView name="side" history={createMemoryHistory(["/about"])} />
      </aside>
    </>
  ),
};

const shellRoutes: readonly ClientRoute[] = [
  { id: "/", path: "/", rootLayout: true, layouts: [shell], page: { default: () => <p class="home">home</p> } },
  { id: "/about", path: "/about", rootLayout: true, layouts: [shell], page: { default: () => <p class="about">about</p> } },
];

// A root layout that renders the whole document, for unsafeHydrateDocument.
const htmlShell: RouteModule = {
  default: (props: { readonly children?: JSX.Element }) => (
    <html lang="de" data-theme="dark">
      <head>
        <RouterHead />
      </head>
      <body>
        {props.children}
        <RouterScripts />
      </body>
    </html>
  ),
};

const request = (path: string, matched?: RenderRequest["routes"]): RenderRequest => ({ url: path, buildId: "b1", views: [{ name: "page", path }], routes: matched });

const Links = (): JSX.Element => <Link to="/machines/[id]" params={{ id: "m1" }} data-href={buildHref("/machines/[id]", { params: { id: "m1" } })} />;

// The test registry has no /café.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const AnyLink = Link as unknown as Component<Record<string, unknown>>;
const Cafe = (): JSX.Element => <AnyLink to="/café" id="cafe" activeClass="on" />;

const LeftOut = (): JSX.Element => (
  <>
    <a id="item" href={buildHref("/items/[id]", { params: { id: "1" } })} />
    <a id="about" href={buildHref("/about/")} />
    <a id="unknown" href={buildHref("/nowhere/")} />
  </>
);

describe("createServerEntry", () => {
  it.each([
    ["always", "/machines/m1/", true],
    ["preserve", "/machines/m1", true],
    ["redirect", "/machines/m1", false],
    [undefined, "/machines/m1", false],
  ] as const)("renders links under the %s trailing-slash policy and sends it to the client", async (trailingSlash, href, sent) => {
    const h = host();
    const table: readonly ClientRoute[] = [...routes, { id: "/", path: "/", page: { default: Links } }];
    createServerEntry({ routes: table, assets, host: h.host })({ ...request("/"), trailingSlash });
    const html = await h.html;
    expect(html).toContain(` href="${href}"`);
    expect(html).toContain(`data-href="${href}"`);
    expect(html.includes("gosolid:trailing-slash")).toBe(sent);
  });

  it.each([
    ["always", "/items/1/", "/about/"],
    ["preserve", "/items/1", "/about/"],
    ["redirect", "/items/1", "/about"],
  ] as const)("applies the %s policy to links to routes a dev bundle leaves out", async (trailingSlash, item, about) => {
    const paths = [
      { id: "/", path: "/" },
      { id: "/about", path: "/about" },
      { id: "/items/[id]", path: "/items/{id}" },
    ];
    // A lazy page, so the table is copied once its modules are in.
    const table: readonly ClientRoute[] = Object.defineProperty([{ id: "/", path: "/", page: () => Promise.resolve({ default: LeftOut }) }], ROUTE_PATHS, { value: paths });
    const h = host();
    createServerEntry({ routes: table, assets, host: h.host })({ ...request("/"), trailingSlash });
    const html = await h.html;
    const hrefOf = (id: string): string | undefined => new RegExp(`<a[^>]*id="${id}"[^>]*>`).exec(html)?.[0].match(/href="([^"]*)"/)?.[1];
    expect([hrefOf("item"), hrefOf("about"), hrefOf("unknown")]).toEqual([item, about, "/nowhere/"]);
  });

  it("marks a link to a static non-ASCII route as active", async () => {
    const h = host();
    createServerEntry({ routes: [{ id: "/café", path: "/café", page: { default: Cafe } }], assets, host: h.host })(request("/caf%C3%A9"));
    const link = /<a[^>]*id="cafe"[^>]*>/.exec(await h.html)?.[0] ?? "";
    expect(link).toContain('aria-current="page"');
    expect(link).toContain("data-active");
    expect(link).toContain('class="on"');
  });

  it("installs __render and streams a standards-mode page with preload links", async () => {
    const h = host();
    const render = createServerEntry({ routes, assets, host: h.host });
    expect(h.host["__render"]).toBe(render);
    render(request("/machines/m1"));
    const html = await h.html;
    expect(html.startsWith("<!DOCTYPE html><html")).toBe(true);
    expect(h.fetches).toEqual([[0, "summary"]]);
    expect(html).toContain('<meta name="gosolid-build-id" content="b1"');
    expect(html).toContain('<link rel="stylesheet" href="/_client/assets/entry-abc.css"');
    for (const chunk of ["entry-client-abc.js", "web-abc.js", "page-abc.js"]) {
      expect(html).toContain(`<link rel="modulepreload" href="/_client/assets/${chunk}"`);
    }
    expect(html).toContain('<script type="module" src="/_client/assets/entry-client-abc.js"></script>');
    expect(html).toMatch(/<title[^>]*>Machine<\/title>/);
    expect(html).toMatch(/<div id="app"><main[^>]*><h1[^>]*class="hostname"[^>]*>m1\.lab<\/h1><\/main><\/div>/);
  });

  it("loads each layout's data with the page's by key, and caches it under the query the data reads", async () => {
    const h = host();
    const orgLayout: RouteModule = {
      default: (props: { readonly data: { readonly org: { data(): Machine | undefined } }; readonly children?: JSX.Element }) => (
        <section class="org" data-keys={Object.keys(props.data).join(",")}>
          {props.data.org.data()?.hostname}
          {props.children}
        </section>
      ),
      route: { data: { org: call("machine.get", { id: query("org") }) } },
    };
    const list: RouteModule = {
      default: (props: { readonly data: { readonly [key: string]: unknown } }) => <p class="keys">{Object.keys(props.data).join(",")}</p>,
      route: { data: { list: call("machine.search", { q: query("q"), page: param("id"), limit: 5 }) } },
    };
    const table: readonly ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", layouts: [layout, orgLayout], page: list }];
    createServerEntry({ routes: table, assets, host: h.host })(request("/machines/m1?q=gpu&org=o1&tab=logs"));
    const html = await h.html;
    // Go binds the inputs; JS names only the view and the key.
    expect(h.fetches).toEqual([
      [0, "$layout[1].org"],
      [0, "list"],
    ]);
    expect(html).toMatch(/<section[^>]*data-keys="org"[^>]*>(<!--\$-->)?m1\.lab/);
    expect(html).toMatch(/<p[^>]*class="keys"[^>]*>list<\/p>/);
    // The client finds the values under the path plus the params the data reads.
    expect(html).toContain('"gosolid:data:/machines/m1?org=o1&q=gpu"');
    expect(html).toContain('"$layout[1].org"');
  });

  it("renders a late value when the suspended render starts over", async () => {
    const h = host();
    const late: ServerHost = {
      ...h.host,
      __goFetch: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { id: "m1", hostname: "m1.lab" };
      },
    };
    const page: RouteModule = {
      ...machine,
      // <Dynamic> has no template of its own to hold the read, so the view renders again.
      default: (props: { readonly data: { readonly summary: { data(): Machine | undefined } } }) => (
        <Dynamic component="h1">{props.data.summary.data()?.hostname ?? "no value"}</Dynamic>
      ),
    };
    createServerEntry({ routes: [{ id: "/machines/[id]", path: "/machines/{id}", page }], assets, host: late })(request("/machines/m1"));
    const html = await h.html;
    expect(html).toContain("m1.lab</h1>");
    expect(html).not.toContain("no value");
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
      route: { data: { site: call("machine.get", { id: "home" }) } },
    };
    const table: readonly ClientRoute[] = [
      { id: "not-found", path: "/_not-found", layouts: [site], page: { default: () => <p class="missing">Nothing here.</p> } },
    ];
    createServerEntry({ routes: table, assets, host: h.host })(request("/nope"));
    const html = await h.html;
    expect(h.fetches).toEqual([[0, "$layout[0].site"]]);
    expect(html).toMatch(/<section[^>]*class="site"[^>]*>(<!--\$-->)?m1\.lab/);
    expect(html).toContain("Nothing here.");
  });

  it("renders the route Go matched instead of matching the path itself", async () => {
    const h = host();
    createServerEntry({ routes, assets, host: h.host })(request("/machines/m1", [{ id: "not-found", params: {} }]));
    const html = await h.html;
    expect(html).toContain("Nothing here.");
    expect(h.fetches).toEqual([]);

    const none = host();
    createServerEntry({ routes, assets, host: none.host })(request("/machines/m1", [{ id: "", params: {} }]));
    await none.html;
    expect(none.fetches).toEqual([]);
  });

  it("distinguishes explicit searches on the request path, including an empty search", async () => {
    const h = host();
    const page = { ...machine, route: { data: { summary: call("machine.get", { id: query("q") }) } } };
    createServerEntry({ routes: [{ id: "/", path: "/", page }], assets, host: h.host })({
      url: "/?q=one",
      buildId: "b1",
      views: [
        { name: "page", path: "/" },
        { name: "peek", path: "/", search: "?q=two" },
        { name: "empty", path: "/", search: "" },
        { name: "duplicate", path: "/", search: "q=two&tab=ignored" },
      ],
    });
    await h.html;
    expect(h.fetches).toEqual([[0, "summary"], [1, "summary"], [2, "summary"]]);
  });

  it("asks Go for each view's data by its index", async () => {
    const h = host();
    const req: RenderRequest = {
      url: "/machines/m1",
      buildId: "b1",
      views: [
        { name: "page", path: "/machines/m1" },
        { name: "peek", path: "/machines/m2" },
        { name: "drawer", path: "/machines/m1" },
      ],
      routes: [
        { id: "/machines/[id]", params: { id: "m1" } },
        { id: "/machines/[id]", params: { id: "m2" } },
        { id: "/machines/[id]", params: { id: "m1" } },
      ],
    };
    createServerEntry({ routes, assets, host: h.host })(req);
    await h.html;
    // The third view shows the first one's path, so it shares its data.
    expect(h.fetches).toEqual([
      [0, "summary"],
      [1, "summary"],
    ]);
  });

  it("escapes markup in loader data and the head title through the real SSR stream", async () => {
    const evil = "</script><script>alert(1)</script><!--<x>";
    const titled: RouteModule = {
      default: (props: { readonly data: { readonly summary: { data(): Machine | undefined } } }) => <h1 class="hostname">{props.data.summary.data()?.hostname}</h1>,
      route: { data: { summary: call("machine.get", { id: param("id") }) }, head: { title: evil } },
    };
    const table: readonly ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", page: titled }];
    const h = host({ id: "m1", hostname: evil });
    createServerEntry({ routes: table, assets, host: h.host })(request("/machines/m1"));
    const html = await h.html;
    // The only script elements are the ones the page means to have: the
    // hydration script, the entry, and Solid's serialized data.
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("<!--<x>");
    expect(html).not.toMatch(/<\/script><script>alert/);
    expect(html).toMatch(/<title[^>]*>&lt;\/script>&lt;script>alert\(1\)&lt;\/script>&lt;!--&lt;x><\/title>/);
    expect(html).toMatch(/<h1[^>]*class="hostname"[^>]*>&lt;\/script>&lt;script>alert\(1\)&lt;\/script>&lt;!--&lt;x><\/h1>/);
    // Inside a <script>, every "<" is escaped, so nothing can close it or
    // open a comment.
    const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(([, body]) => body ?? "");
    for (const body of scripts) expect(body).not.toMatch(/<\/script|<!--/i);
    const data = scripts.filter((body) => body.includes("alert(1)"));
    expect(data.length).toBeGreaterThan(0);
    for (const body of data) expect(body).not.toContain("<");
    expect([...html.matchAll(/<script/g)].length).toBe([...html.matchAll(/<\/script>/g)].length);
  });

  it("keeps the nonce local to each render across bootstrap, modules and streamed data", async () => {
    await Promise.all(["firstNonce", "secondNonce"].map(async (nonce) => {
      const h = host();
      const rootLayout = nonce === "firstNonce" ? { Document } : {};
      createServerEntry({ routes, assets: { ...assets, scripts: ["/@vite/client"] }, layout: rootLayout, host: h.host })({
        ...request("/machines/m1"),
        nonce,
      });
      const html = await h.html;
      const scripts = html.match(/<script\b[^>]*>/gi) ?? [];
      expect(scripts.length).toBeGreaterThanOrEqual(4);
      expect(html.includes("/custom.js")).toBe(nonce === "firstNonce");
      for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
      // What Vite's preload helper reads.
      expect(html.match(/<meta property="csp-nonce"[^>]*>/g)).toEqual([expect.stringContaining(`nonce="${nonce}"`)]);
    }));
  });

  it("writes no nonce attribute when the request has none", async () => {
    const h = host();
    createServerEntry({ routes, assets, layout: { Document }, host: h.host })(request("/machines/m1"));
    expect(await h.html).not.toContain("nonce");
  });

  it("renders the root layout's Document around #app and the scripts", async () => {
    const h = host();
    createServerEntry({ routes, assets: { ...assets, scripts: ["/@vite/client"] }, layout: { Document }, host: h.host })(request("/machines/m1"));
    const html = await h.html;
    expect(html).toContain('<html lang="fr"');
    expect(html).toContain('<meta name="theme" content="dark"');
    expect(html).toContain('<meta name="gosolid-build-id" content="b1"');
    expect(html).toMatch(/<body class="custom"><div id="app"><main[^>]*><h1[^>]*class="hostname"[^>]*>m1\.lab<\/h1><\/main><\/div><script type="module"/);
    expect(html.indexOf('src="/@vite/client"')).toBeLessThan(html.indexOf('src="/_client/assets/entry-client-abc.js"'));
    // The document is outside hydration: no hydration key on <html> or <body>.
    expect(html).not.toMatch(/<(html|body)[^>]*_hk=/);
  });

  it("renders the default document when the root layout has no Document", async () => {
    const h = host();
    createServerEntry({ routes, assets, layout: {}, host: h.host })(request("/machines/m1"));
    const html = await h.html;
    expect(html).toMatch(/^<!DOCTYPE html><html lang="en"><head>/);
    expect(html).toMatch(/<body><div id="app">/);
  });

  it("renders the root layout once, around the page view and the views inside it", async () => {
    const h = host();
    createServerEntry({ routes: shellRoutes, assets, host: h.host })(request("/"));
    const html = await h.html;
    expect(html.match(/class="top"/g)).toHaveLength(1);
    expect(html).toMatch(/<main[^>]*><p[^>]*class="home"[^>]*>home<\/p><\/main>/);
    // The secondary view renders its page without the root layout.
    expect(html).toMatch(/<aside[^>]*><p[^>]*class="about"[^>]*>about<\/p><\/aside>/);
  });

  it("hydrates the whole document with unsafeHydrateDocument", async () => {
    const h = host();
    const table: readonly ClientRoute[] = [{ id: "/", path: "/", rootLayout: true, layouts: [htmlShell], page: { default: () => <p class="home">home</p> } }];
    createServerEntry({ routes: table, assets, layout: { Document }, unsafeHydrateDocument: true, host: h.host })(request("/"));
    const html = await h.html;
    expect(html).toMatch(/^<!DOCTYPE html><html[^>]*lang="de"/);
    expect(html).toMatch(/<html[^>]*_hk=/);
    // Document goes unused, and there is no #app.
    expect(html).not.toContain('lang="fr"');
    expect(html).not.toContain('id="app"');
    expect(html).toContain('<meta name="gosolid-build-id" content="b1"');
    expect(html).toMatch(/<body><!--\$--><p[^>]*class="home"[^>]*>home<\/p>.*<script type="module" src="\/_client\/assets\/entry-client-abc\.js"><\/script>.*<\/body><\/html>$/);
  });

  it("renders the routes' titles through the app's head", async () => {
    const h = host();
    const head = { titleTemplate: "%s · My App", meta: [{ name: "description", content: "Fleet" }] } as const;
    createServerEntry({ routes, assets, head, host: h.host })(request("/machines/m1"));
    const html = await h.html;
    expect(html).toMatch(/<title[^>]*>Machine · My App<\/title>/);
    expect(html).toMatch(/<meta[^>]*name="description"[^>]*content="Fleet"[^>]*data-gosolid-head/);
  });

  it("hands a failed render to __hostDone", async () => {
    const h = host();
    const broken: ClientRoute = { id: "/", path: "/", page: () => Promise.reject(new Error("no chunk")) };
    createServerEntry({ routes: [broken], assets, host: h.host })(request("/"));
    await expect(h.html).rejects.toThrow("no chunk");
  });

  // QuickJS throws null when it is out of memory.
  it.each([null, undefined])("hands a render that throws %s to __hostDone as an error", async (thrown) => {
    const component = (): never => {
      throw thrown;
    };
    for (const page of [{ default: component }, () => Promise.reject(thrown)]) {
      const h = host();
      createServerEntry({ routes: [{ id: "/", path: "/", page }], assets, host: h.host })(request("/"));
      await expect(h.html).rejects.toContain("null or undefined");
    }
  });

  it("writes the doctype and the shell at once, so Go can refuse both", async () => {
    const h = host();
    const writes: string[] = [];
    const recording: ServerHost = {
      ...h.host,
      __hostWrite: (chunk) => {
        writes.push(chunk);
      },
    };
    createServerEntry({ routes, assets, host: recording })(request("/machines/m1"));
    await h.html;
    expect(writes[0]).toMatch(/^<!DOCTYPE html><html[^]*<div id="app">/);
  });
});

// Runs the page's inline scripts, as a browser does, then `read` with the
// loader values they hand to hydration as `values`.
async function hydrated(html: string, read: string): Promise<unknown> {
  const scripts = html
    .split("<script>")
    .slice(1)
    .map((rest) => rest.slice(0, rest.indexOf("</script>")));
  const setup = "var self = globalThis, window = self, document = { addEventListener() {}, getElementById() {}, querySelector() {} };";
  const result: unknown = await runInNewContext(`${setup}${scripts.join("\n")};_$HY.r["gosolid:data:/"].then(({ values }) => ${read})`);
  return result;
}

const Body = (props: { readonly data: { readonly body: { data(): JsonValue | undefined } } }): JSX.Element => <p>{typeof props.data.body.data()}</p>;

function renderBody(data: JsonValue): Promise<string> {
  const h = host(data);
  const page: RouteModule = { default: Body, route: { data: { body: call("plain.get", { id: "body" }) } } };
  createServerEntry({ routes: [{ id: "/", path: "/", page }], assets, host: h.host })(request("/"));
  return h.html;
}

// The serialized body, escaped. Seroval still writes a short one itself.
async function escaped(text: string): Promise<string> {
  const found = /\{body:(?:\$R\[\d+\]=)?"((?:[^"\\]|\\.)*)"/.exec(await renderBody(text))?.[1];
  if (found === undefined) throw new Error("no serialized body");
  return found;
}

describe("large strings in loader data", () => {
  const unit = '\\"\n\r\b\t\f<\u2028\u2029\\x3C\\u2028$&é</script>';
  const mixed = unit.repeat(10_000);

  // A regex replace over this many matches runs QuickJS out of its default 32 MiB.
  it.each([
    ["<", "<".repeat(400_000)],
    ["U+2028", "\u2028".repeat(400_000)],
    ["U+2029", "\u2029".repeat(400_000)],
    ["markup", "<li>item</li>\n".repeat(110_000)],
    ["every escaped character", mixed],
    ["a control character", `${"<".repeat(200_000)}\0`],
  ])("escapes a string dense with %s without a regex replace", async (_name, text) => {
    const replace = vi.spyOn(String.prototype, "replace");
    try {
      const html = await renderBody({ nested: [text] });
      const dense = replace.mock.contexts.filter((context) => String(context).length >= text.length);
      expect(dense).toHaveLength(0);
      expect(html).not.toMatch(/[\u2028\u2029]/);
      expect(await hydrated(html, "values.body.nested[0]")).toBe(text);
    } finally {
      replace.mockRestore();
    }
  });

  it.each([unit, `${unit}\u{1F600}\0\ud800`])("escapes a large string as seroval does: %j", async (text) => {
    expect(await escaped(text.repeat(2_000))).toBe((await escaped(text.repeat(10))).repeat(200));
  });

  it("leaves a cyclic value to seroval", async () => {
    const data: { [key: string]: JsonValue } = { text: mixed };
    data["self"] = data;
    const html = await renderBody(data);
    expect(await hydrated(html, "values.body.self === values.body && values.body.text")).toBe(mixed);
  });

  it.each([
    ["a bare string", mixed],
    ["a list", [mixed, "small", mixed]],
    ["an object", { a: { b: mixed }, n: null }],
    ["an own __proto__ key", { ["__proto__"]: mixed, a: 1 }],
  ])("sends %s once and unchanged", async (_name, data) => {
    const html = await renderBody(data);
    expect(html.split((await escaped(unit.repeat(10))).repeat(1_000))).toHaveLength(2);
    expect(await hydrated(html, "JSON.stringify(values.body)")).toBe(JSON.stringify(data));
  });
});
