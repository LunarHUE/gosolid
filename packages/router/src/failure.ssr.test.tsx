// Cold loads whose loaders fail, rendered through createServerEntry into the
// pages failure.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes } from "./fixtures/failure-app.js";
import { createServerEntry, type ServerHost } from "./server.js";

const assets = {
  entry: "/_client/entry.js",
  scripts: [],
  css: [],
  modulepreload: [],
  routes: { "not-found": { css: ["/_client/not-found.css"], modulepreload: [] } },
};

/** A loader failure as Go's prelude rejects with it. */
const failure = (code: string): Error => Object.assign(new Error(code), { code });

/**
 * Renders /items/<id> with the page and the side view. `outcome` gives a
 * key's failure code, and `late` the keys that answer only once the shell is out.
 */
async function render(outcome: Record<string, string> = {}, late: readonly string[] = [], id = "i1") {
  const chunks: string[] = [];
  const fetches: string[] = [];
  const onShell: (() => void)[] = [];
  const shell = new Promise<void>((done) => onShell.push(done));
  const answer = async (key: string) => {
    if (late.includes(key)) await shell;
    const code = outcome[key];
    if (code !== undefined) throw failure(code);
    return { hostname: `${key}!` };
  };
  const error = await new Promise<unknown>((resolve) => {
    const host: ServerHost = {
      __hostWrite: (chunk) => {
        chunks.push(chunk);
        if (chunk.includes("<html")) setTimeout(() => onShell.forEach((done) => done()), 5);
      },
      __hostDone: resolve,
      __goFetch: (view, key) => {
        fetches.push(`${view}/${key}`);
        return answer(key);
      },
    };
    createServerEntry({ routes: routes.map(({ page, ...route }) => ({ ...route, page: async () => (typeof page === "function" ? page() : page) })), assets, host })({
      url: `/items/${id}`,
      buildId: "b1",
      views: [
        { name: "page", path: `/items/${id}` },
        { name: "side", path: "/side" },
      ],
    });
  });
  const html = chunks.join("");
  return { html, shell: chunks.slice(0, 2).join(""), fetches, error };
}

const pageKeys = ["0/$layout[0].site", "0/$layout[1].nav", "0/item", "0/extra", "0/slow", "1/$layout[0].site", "1/side"];

describe("a cold load whose required loader fails", () => {
  it("shows the not-found page, with its own data, inside the layouts that loaded", async () => {
    const { html, fetches } = await render({ item: "not_found" });
    expect(html).toMatch(/class="site"[^>]*>\$layout\[0\]\.site!/);
    expect(html).toMatch(/class="nav"[^>]*>\$layout\[1\]\.nav!/);
    expect(html).toMatch(/class="missing"[^>]*>Nothing here\. Try \$not-found\.popular!\./);
    expect(html).not.toContain('class="item"');
    expect(html).toMatch(/<title[^>]*>Not found<\/title>/);
    expect(html).toContain('href="/_client/not-found.css"');
    // The render started over, and no loader did.
    expect(fetches).toEqual([...pageKeys, "0/$not-found.popular"]);
    expect(html.match(/<!DOCTYPE html>/g)).toHaveLength(1);
    await expect(html).toMatchFileSnapshot("./fixtures/failure-missing.html");
  });

  it("shows the nearest error.tsx with only the safe code", async () => {
    const { html, fetches } = await render({ item: "loader_failed" });
    expect(html).toMatch(/class="nav"[^>]*>\$layout\[1\]\.nav!/);
    expect(html).toMatch(/class="item-error"[^>]*>gosolid\[GS601\]: loader_failed</);
    expect(html).not.toContain('class="item"');
    expect(html).toMatch(/<title[^>]*>500<\/title>/);
    expect(fetches).toEqual(pageKeys);
    await expect(html).toMatchFileSnapshot("./fixtures/failure-error.html");
  });

  it("replaces a layout whose own loader fails, below the error.tsx above it", async () => {
    // The outermost failure decides, whichever lands first.
    const { html } = await render({ item: "not_found", "$layout[1].nav": "timeout" });
    expect(html).toMatch(/class="site"/);
    expect(html).toMatch(/class="root-error"[^>]*>gosolid\[GS601\]: timeout</);
    expect(html).not.toContain('class="nav"');
    expect(html).not.toContain('class="missing"');
    await expect(html).toMatchFileSnapshot("./fixtures/failure-layout.html");
  });

  it("says so in a line of text when no error.tsx is above the failure", async () => {
    const { html } = await render({ "$layout[0].site": "loader_failed" });
    expect(html).toMatch(/<div id="app"><p[^>]*role="alert"[^>]*>Something went wrong\.<\/p><\/div>/);
  });

  it("shows the failure even when the page reads the key inside <Loading>", async () => {
    const { html } = await render({ slow: "not_found" });
    expect(html).toContain('class="missing"');
  });

  it("moves to the next error.tsx when the nearest one throws, and fails the render without another", async () => {
    const outer = await render({ item: "loader_failed" }, [], "broken");
    expect(outer.html).toContain('class="root-error"');
    expect(outer.html).toContain('class="site"');
    expect(outer.error).toBeUndefined();

    const none = await render({ item: "loader_failed" }, [], "all-broken");
    expect(none.error).toMatchObject({ message: "root-error broke" });
    // Nothing went out, so Go can still answer with a status.
    expect(none.html).toBe("");
  });
});

describe("a cold load whose other loaders fail", () => {
  it("keeps an optional key's failure on its read", async () => {
    const { html, fetches } = await render({ extra: "not_found" });
    expect(html).toMatch(/class="name"[^>]*>item!/);
    expect(html).toMatch(/class="extra"[^>]*>failed: gosolid\[GS601\]: not_found/);
    expect(html).toMatch(/<title[^>]*>Item<\/title>/);
    expect(fetches).toEqual(pageKeys);
    await expect(html).toMatchFileSnapshot("./fixtures/failure-optional.html");
  });

  it("keeps a secondary view's failure in that view", async () => {
    const { html } = await render({ side: "loader_failed" });
    expect(html).toMatch(/class="name"[^>]*>item!/);
    expect(html).toMatch(/<aside[^>]*><p[^>]*role="alert"[^>]*>Something went wrong\.<\/p><\/aside>/);
    await expect(html).toMatchFileSnapshot("./fixtures/failure-side.html");
  });

  it("finishes the page when a key inside <Loading> fails after the shell, and tells the client", async () => {
    for (const [code, file] of [
      ["loader_failed", "failure-late.html"],
      ["not_found", "failure-late-missing.html"],
    ] as const) {
      const { html, shell, fetches, error } = await render({ slow: code }, ["slow"]);
      expect(shell).toMatch(/class="name"[^>]*>item!/);
      expect(shell).toContain('class="slow-pending"');
      // The fallback stays: the read's content never renders without its value.
      expect(html).not.toContain("no value");
      expect(html).not.toMatch(/<template id="\w+"[^>]* e>/);
      expect(html).toContain(`late:`);
      expect(html).toContain(`slow:"${code}"`);
      expect(error).toBeUndefined();
      expect(fetches).toEqual(pageKeys);
      await expect(html).toMatchFileSnapshot(`./fixtures/${file}`);
    }
  });
});
