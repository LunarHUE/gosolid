import { lazy, Loading } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { ClientRoute } from "./router.js";
import { createServerEntry, type ClientAssets } from "./server.js";

const assets: ClientAssets = {
  entry: "/_client/entry.js",
  scripts: [],
  css: ["/_client/entry.css"],
  modulepreload: ["/_client/entry.js"],
  routes: { "/": { css: ["/_client/route.css"], modulepreload: ["/_client/route.js"] } },
};
const panelPath = "src/fixtures/lazy-panel.tsx";
const withModules: ClientAssets = {
  ...assets,
  modules: { [panelPath]: { css: ["/_client/route.css", "/_client/panel.css"], modulepreload: ["/_client/panel.js", "/_client/route.js", "/_client/shared.js"] } },
};

// Fresh components per call, so the first render is a cold one.
function server(clientAssets: ClientAssets, boundary: boolean) {
  const Panel = lazy(() => import("./fixtures/lazy-panel.js"));
  const page = boundary
    ? () => (
        <Loading fallback={<i>loading</i>}>
          <Panel name="one" />
        </Loading>
      )
    : () => <Panel name="one" />;
  const routes: readonly ClientRoute[] = [{ id: "/", path: "/", page: { default: page } }];
  return (): Promise<string> =>
    new Promise((resolve, reject) => {
      let out = "";
      createServerEntry({
        routes,
        assets: clientAssets,
        host: {
          __hostWrite: (chunk) => {
            out += chunk;
          },
          __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
          __goFetch: () => Promise.reject(new Error("no data")),
        },
      })({ url: "/", buildId: "b1", nonce: "abc", views: [{ name: "page", path: "/" }] });
    });
}

const count = (html: string, text: string): number => html.split(text).length - 1;

describe("lazy() in a server render", () => {
  it.each([
    ["inside <Loading>", true],
    ["without a boundary", false],
  ])("renders %s on the first and later requests", async (_name, boundary) => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const render = server(withModules, boundary);
    for (let request = 0; request < 3; request++) {
      const html = await render();
      expect(html).toMatch(/<p[^>]*class="panel"[^>]*>panel /);
      // The chunk the browser imports before it hydrates the component.
      expect(html).toMatch(/_assets"\]=.*"\/_client\/panel\.js"/);
      for (const file of ["panel.js", "shared.js", "route.js"]) expect(count(html, `<link rel="modulepreload" href="/_client/${file}"`)).toBe(1);
      for (const file of ["panel.css", "route.css"]) expect(count(html, `<link rel="stylesheet" href="/_client/${file}"`)).toBe(1);
      expect(html).toMatch(/<link rel="modulepreload" href="\/_client\/panel\.js"[^>]* nonce="abc"/);
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("still fails with Solid's message for assets that list no modules", async () => {
    await expect(server(assets, true)()).rejects.toThrow("no asset manifest is set");
  });
});
