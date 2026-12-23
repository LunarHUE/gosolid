// Renders fixtures/query-view-app.ts through createServerEntry into the page
// client.query-view.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes } from "./fixtures/query-view-app.js";
import { createServerEntry, type RenderView } from "./server.js";

function render(url: string, views: readonly RenderView[]): Promise<string> {
  let out = "";
  return new Promise((resolve, reject) => {
    createServerEntry({
      // Lazy, as a server bundle may have them: only the views Go names are loaded.
      routes: routes.map(({ page, ...route }) => ({ ...route, page: async () => (typeof page === "function" ? page() : page) })),
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: async () => ({ name: "one" }),
      },
    })({ url, buildId: "b1", views });
  });
}

const recorded = (html: string): string[] => [...html.matchAll(/"gosolid:route:([^"]*)"/g)].map((match) => match[1] ?? "");

describe("a cold load with secondary views", () => {
  it("records the route of every view it rendered", async () => {
    const html = await render("/?p=/detail", [
      { name: "page", path: "/" },
      { name: "peek", path: "/detail" },
      { name: "side", path: "/side" },
    ]);
    expect(recorded(html)).toEqual(["/", "/detail", "/side"]);
    await expect(html).toMatchFileSnapshot("./fixtures/query-view.html");
  });

  it("records nothing for a view that is closed or still loading its route", async () => {
    // Go names neither /detail nor /side, so nothing loads their modules before the render.
    expect(recorded(await render("/?p=/detail", [{ name: "page", path: "/" }]))).toEqual(["/"]);
    expect(recorded(await render("/", [{ name: "page", path: "/" }]))).toEqual(["/"]);
  });
});
