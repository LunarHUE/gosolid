// Renders fixtures/not-found-context-app.ts through createServerEntry into the
// pages client.not-found-context.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes } from "./fixtures/not-found-context-app.js";
import type { JsonValue } from "./index.js";
import { createServerEntry, type RenderRequest } from "./server.js";

const coded = (code: string): Error => Object.assign(new Error(code), { code });
const flags = (id: string) => ({ beta: true, id });

interface View {
  readonly path: string;
  readonly context: { readonly [name: string]: JsonValue };
  /** The failure code of each key. */
  readonly fails?: { readonly [key: string]: string };
  /** The keys that answer before the shell on a /late path. */
  readonly early?: readonly string[];
  /** What Go answers for `$not-found`. Without one it refuses the key, as an older server does. */
  readonly notFound?: JsonValue;
}

/** Renders `page`, and `drawer` at ?p=. Keys of a /late path answer once the shell is out. */
async function render(page: View, drawer?: View) {
  const views = [page, ...(drawer === undefined ? [] : [drawer])];
  const fetches: string[] = [];
  let html = "";
  let open: (() => void) | undefined;
  const shell = new Promise<void>((resolve) => (open = resolve));
  const request: RenderRequest = {
    url: page.path + (drawer === undefined ? "" : `?p=${drawer.path}`),
    buildId: "b1",
    views: views.map(({ path }, i) => ({ name: i === 0 ? "page" : "drawer", path, search: "" })),
    contexts: views.map(({ context }) => context),
  };
  const error = await new Promise<unknown>((resolve) => {
    createServerEntry({
      routes,
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          html += chunk;
          if (chunk.includes("<html")) setTimeout(() => open?.(), 5);
        },
        __hostDone: resolve,
        __goFetch: async (index, key) => {
          fetches.push(`${index}/${key}`);
          const view = views[index];
          if (view?.path.startsWith("/late") === true && view.early?.includes(key) !== true) await shell;
          if (key === "$not-found") {
            if (view?.notFound === undefined) throw coded("forbidden");
            return view.notFound;
          }
          const code = view?.fails?.[key];
          if (code !== undefined) throw coded(code);
          return { name: "loaded" };
        },
      },
    })(request);
  });
  return { html, error, fetches };
}

const shown = (html: string): string[] => [...html.matchAll(/<(?:p|h1)[^>]*>([^<]*)<\/(?:p|h1)>/g)].map((match) => match[1] ?? "");
const missing = { item: "not_found" };

describe("the not-found page's own middleware on a cold load", () => {
  it("reaches the page and its head when a required loader finds nothing", async () => {
    const { html, error, fetches } = await render({ path: "/items/x", context: {}, fails: missing, notFound: { flags: flags("x") } });
    expect(error).toBeUndefined();
    expect(shown(html)).toEqual(["404 x beta=true"]);
    expect(html).toMatch(/<title[^>]*>404 beta=true<\/title>/);
    expect(fetches).toEqual(["0/item", "0/extra", "0/$not-found"]);
    await expect(html).toMatchFileSnapshot("./fixtures/not-found-context.html");
  });

  it("keeps two views apart, and each layout on its route's context", async () => {
    const [a, b] = [{ tenant: { name: "A" } }, { tenant: { name: "B" } }];
    const { html, error } = await render(
      { path: "/orgs/a", context: a, fails: missing, notFound: { ...a, flags: flags("a") } },
      { path: "/orgs/b", context: b, fails: missing, notFound: { ...b, flags: flags("b") } },
    );
    expect(error).toBeUndefined();
    expect(shown(html)).toEqual(["A", "404 a beta=true", "B", "404 b beta=true"]);
    await expect(html).toMatchFileSnapshot("./fixtures/not-found-context-views.html");
  });

  it("isn't asked for by an optional key, another failure or a path nothing matches", async () => {
    const optional = await render({ path: "/items/x", context: {}, fails: { extra: "not_found" } });
    expect(shown(optional.html)).toEqual(["loaded|gosolid[GS601]: not_found"]);
    const failed = await render({ path: "/items/x", context: {}, fails: { item: "loader_failed" } });
    expect(shown(failed.html)).toEqual(["Something went wrong."]);
    const unmatched = await render({ path: "/nowhere", context: { flags: flags("") } });
    expect(shown(unmatched.html)).toEqual(["404  beta=true"]);
    for (const { fetches } of [optional, failed, unmatched]) expect(fetches).not.toContain("0/$not-found");
  });

  it("writes nothing when that middleware stops the request, so Go can answer", async () => {
    const { html, error } = await render({ path: "/items/x", context: {}, fails: missing, notFound: null });
    expect(html).toBe("");
    expect(error).toBeInstanceOf(Error);
  });

  it("falls back to the view's context when Go is too old to answer", async () => {
    const { html, error } = await render({ path: "/items/x", context: { flags: flags("root") }, fails: missing });
    expect(error).toBeUndefined();
    expect(shown(html)).toEqual(["404 root beta=true"]);
  });

  it("goes along with a failure that comes after the shell", async () => {
    const late = await render({ path: "/late/x", context: {}, fails: missing, notFound: { flags: flags("x") } });
    expect(late.error).toBeUndefined();
    expect(late.html).toContain("notFoundContext:");
    await expect(late.html).toMatchFileSnapshot("./fixtures/not-found-context-late.html");
    const stopped = await render({ path: "/late/x", context: {}, fails: missing, notFound: null });
    expect(stopped.html).toContain("notFoundContext:null");
    await expect(stopped.html).toMatchFileSnapshot("./fixtures/not-found-context-stopped.html");
  });

  it.each([
    ["/late-org/x", "$layout[2].item", "not-found-context-stopped-layout.html"],
    ["/late-reset/x", "item", "not-found-context-stopped-reset.html"],
    ["/late-live/x", "item", "not-found-context-stopped-live.html"],
    ["/late-live-org/x", "$layout[2].live", "not-found-context-stopped-live-layout.html"],
  ])("keeps the fallback of %s when that middleware stops the request after the shell", async (path, key, file) => {
    const { html, error } = await render({ path, context: {}, fails: { [key]: "not_found" }, notFound: null, early: ["$layout[1].live"] });
    expect(error).toBeUndefined();
    expect(html).toContain("notFoundContext:null");
    expect(html).toContain("loading");
    await expect(html).toMatchFileSnapshot(`./fixtures/${file}`);
  });
});
