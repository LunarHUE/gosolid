// Renders fixtures/view-context-app.ts through createServerEntry into the page
// client.view-context.test.ts hydrates.
import { renderToString } from "@solidjs/web";
import { describe, expect, it } from "vitest";
import { outside, routes } from "./fixtures/view-context-app.js";
import { createMemoryHistory, createSharedDataCache, RouterProvider, RouterView, type RouterProviderProps } from "./router.js";
import { createServerEntry, type RenderRequest } from "./server.js";

/** Renders `url` with the page and `drawer`, if Go knows of it, then the side view, which get `contexts` in that order. */
function render(url: string, drawer: string | undefined, contexts: NonNullable<RenderRequest["contexts"]>, table = routes, more: Partial<RenderRequest> = {}): Promise<string> {
  let out = "";
  return new Promise((resolve, reject) => {
    createServerEntry({
      routes: table,
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: () => Promise.resolve({ name: "loaded" }),
      },
    })({
      url,
      buildId: "b1",
      views: [
        { name: "page", path: url.replace(/\?.*/, "") },
        ...(drawer === undefined ? [] : [{ name: "drawer", path: drawer, search: "" }]),
        { name: "side", path: "/plain" },
      ],
      contexts,
      ...more,
    });
  });
}

const shown = (html: string): string[] => [...html.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((match) => match[1] ?? "");

const a = { tenant: { name: "A" } };
const b = { tenant: { name: "B" } };

describe("middleware context of secondary views on a cold load", () => {
  it("gives each view its own tenant, and none to a view without one", async () => {
    const html = await render("/teams/a?p=/orgs/b", "/orgs/b", [a, b, {}]);
    expect(shown(html)).toEqual(["a A", "b B", "plain "]);
    await expect(html).toMatchFileSnapshot("./fixtures/view-context.html");
  });

  it("gives a view its context when the page has none", async () => {
    expect(shown(await render("/?p=/orgs/b", "/orgs/b", [{}, b, {}]))).toEqual(["plain ", "b B", "plain "]);
    expect(shown(await render("/?p=/orgs/b", "/orgs/b", [null, b, null]))).toEqual(["plain ", "b B", "plain "]);
  });

  it("gives an empty context, not the page's, when Go sends none for a view", async () => {
    expect(shown(await render("/teams/a?p=/plain", "/plain", [a, null, null]))).toEqual(["a A", "plain ", "plain "]);
    expect(shown(await render("/teams/a?p=/plain", "/plain", [a]))).toEqual(["a A", "plain ", "plain "]);
  });

  it("shares the page's context with a view on the page's path", async () => {
    expect(shown(await render("/teams/a?p=/teams/a", "/teams/a", [a, a, {}]))).toEqual(["a A", "a A", "plain "]);
  });

  it("shares data too with a view on the page's path", async () => {
    const html = await render("/metered/a?p=/metered/a", "/metered/a", [a, a, {}]);
    expect(shown(html)).toEqual(["a|A|loaded", "a|A|loaded", "plain "]);
    await expect(html).toMatchFileSnapshot("./fixtures/view-context-shared.html");
  });

  it("tells the client no middleware ran only when Go says so", async () => {
    const id = routes.find((route) => route.path === "/items/{id}")?.id ?? "";
    const marked = async (more: { readonly clientMetaOnly?: boolean }): Promise<boolean> =>
      (await render("/items/a", undefined, [{}, {}], routes, { routes: [{ id, params: { id: "a" }, ...more }] })).includes("clientMetaOnly");
    expect(await marked({ clientMetaOnly: true })).toBe(true);
    expect(await marked({})).toBe(false);
  });

  // The query's value, then the escaped path Go makes of it, then the id both decode.
  it.each([
    ["caf%C3%A9", "caf%C3%A9", "café"],
    ["café", "caf%C3%A9", "café"],
    ["caf%25C3%25A9", "caf%C3%A9", "café"],
    ["my%20org", "my%20org", "my org"],
    ["my+org", "my%20org", "my org"],
    ["my%2520org", "my%20org", "my org"],
    ["my%2Borg", "my+org", "my+org"],
    ["a%252Fb", "a%2Fb", "a/b"],
    ["my%252520org", "my%2520org", "my%20org"],
  ])("finds the context and data of a drawer at ?p=/items/%s", async (value, path, id) => {
    const html = await render(`/teams/a?p=/items/${value}`, `/items/${path}`, [a, b, {}]);
    expect(shown(html)).toEqual(["a A", `${id}|B|loaded`, "plain "]);
    expect(html).toContain(`"gosolid:data:/items/${path}"`);
  });

  it("keeps an escaped slash apart from a real one", async () => {
    // Go matched another path than the drawer shows, so it has nothing for it.
    expect(shown(await render("/teams/a?p=/items/a%252Fb", "/items/a/b", [a, b, {}]))).toEqual(["a A", "plain "]);
  });

  // The last two read the tenant unguarded, one in a layout too. The page is
  // on the drawer's route or not, and has a tenant or not.
  it.each(["/teams/a", "/strict/a", "/"])("renders the fallback on %s for a drawer Go doesn't know of", async (page) => {
    for (const drawer of ["/orgs/x", "/items/x", "/teams/b", "/strict/b"]) {
      const html = await render(`${page}?p=${drawer}`, undefined, [page === "/" ? {} : a, {}]);
      expect(shown(html)).toEqual([page === "/" ? "plain " : "a A", "plain "]);
      expect(html).toMatch(/<i[^>]*>waiting<\/i>/);
      // The fallback can't read the page's tenant either.
      expect(outside.read).toEqual([{}, {}]);
      // The browser has to ask Go, whether the route has loaders or not.
      expect(html).not.toContain(`"gosolid:data:${drawer}"`);
    }
  });

  it("sends nothing about that drawer when its module loads during the render", async () => {
    const table = routes.map((r) => ({ ...r, page: async () => (typeof r.page === "function" ? r.page() : r.page) }));
    const html = await render("/items/a?p=/teams/b", undefined, [a, {}], table);
    expect(shown(html)).toEqual(["a|A|loaded", "plain "]);
    expect(html).toMatch(/<i[^>]*>waiting<\/i>/);
    expect(html).not.toContain("/teams/b\"");
  });

  it("shares the page's context with a drawer Go doesn't know of on the page's path", async () => {
    expect(shown(await render("/teams/a?p=/teams/a", undefined, [a, {}]))).toEqual(["a A", "a A", "plain "]);
  });

  it("renders the page the client hydrates at an unescaped drawer path", async () => {
    const html = await render("/teams/a?p=/items/caf%C3%A9", "/items/caf%C3%A9", [a, b, {}]);
    await expect(html).toMatchFileSnapshot("./fixtures/view-context-escaped.html");
  });

  it("renders the page the client hydrates with a drawer Go doesn't know of", async () => {
    const html = await render("/strict/a?p=/strict/b", undefined, [a, {}]);
    await expect(html).toMatchFileSnapshot("./fixtures/view-context-unlisted.html");
  });
});

function renderDrawer(path: string, props: Pick<RouterProviderProps, "context" | "serverContexts" | "serverRoutes">): string {
  const cache = createSharedDataCache();
  cache.seed("/items/café", { item: { name: "seeded" } });
  // The root layout has views of its own; these are the page and one beside it.
  const table = routes.map((route) => ({ ...route, layouts: [] }));
  return renderToString(() => (
    <RouterProvider routes={table} cache={cache} {...props}>
      <RouterView history={createMemoryHistory(["/teams/a"])} />
      <RouterView name="drawer" history={createMemoryHistory([path])} />
    </RouterProvider>
  ));
}

describe("a hand-written server render", () => {
  it("still gives every view the one context it passes", () => {
    const html = renderDrawer("/items/caf%C3%A9", { context: a });
    expect(shown(html)).toEqual(["a A", "café|A|seeded"]);
    expect(html).not.toContain("gosolid:view-contexts");
  });

  it("finds contexts and routes in maps with either spelling", () => {
    for (const [key, path] of [["/items/café", "/items/caf%C3%A9"], ["/items/caf%C3%A9", "/items/café"]] as const) {
      const serverContexts = new Map([["/teams/a", a], [key, b]]);
      const serverRoutes = new Map([[key, { id: "/items/[id]", params: { id: "from Go" } }]]);
      expect(shown(renderDrawer(path, { context: a, serverContexts, serverRoutes }))).toEqual(["a A", "from Go|B|seeded"]);
    }
  });
});
