// Renders fixtures/view-context-app.ts through createServerEntry into the page
// client.view-context.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes } from "./fixtures/view-context-app.js";
import { createServerEntry, type RenderRequest } from "./server.js";

/** Renders `url` with the page, a drawer and the side view, which get `contexts` in that order. */
function render(url: string, drawer: string, contexts: NonNullable<RenderRequest["contexts"]>): Promise<string> {
  let out = "";
  return new Promise((resolve, reject) => {
    createServerEntry({
      routes,
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: () => Promise.reject(new Error("no route has data")),
      },
    })({
      url,
      buildId: "b1",
      views: [
        { name: "page", path: url.replace(/\?.*/, "") },
        { name: "drawer", path: drawer, search: "" },
        { name: "side", path: "/plain" },
      ],
      contexts,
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
});
