// Renders fixtures/rewrite-app.ts through createServerEntry, as Go does for
// the target of a rewrite, into the page client.rewrite.test.ts hydrates.
import { expect, it } from "vitest";
import { routes } from "./fixtures/rewrite-app.js";
import { createServerEntry } from "./server.js";

it("renders links from the rewritten path, the only one Go passes on", async () => {
  let out = "";
  const html = await new Promise<string>((resolve, reject) => {
    createServerEntry({
      routes,
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: async () => null,
      },
    })({ url: "/items/new?ref=promo", buildId: "b1", views: [{ name: "page", path: "/items/new" }] });
  });
  expect(html).toContain('href="/items/new?ref=promo&amp;floor=2"');
  await expect(html).toMatchFileSnapshot("./fixtures/rewrite.html");
});
