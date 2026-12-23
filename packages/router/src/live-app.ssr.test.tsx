// Renders fixtures/live-app.ts through createServerEntry, into the page
// router.adapter.test.ts hydrates.
import { describe, expect, it } from "vitest";
import { routes, transport } from "./fixtures/live-app.js";
import type { JsonValue } from "./index.js";
import { createServerEntry } from "./server.js";

const values: { readonly [key: string]: JsonValue } = { machine: { machine: { name: "ada" } }, "$layout[0].fleet": { total: 7 } };

/** Renders `path`, and records what had been written when `load` last ran. */
function render(path: string, load: (key: string) => Promise<JsonValue>): { readonly html: Promise<string>; readonly soFar: () => string } {
  let out = "";
  const html = new Promise<string>((resolve, reject) => {
    createServerEntry({
      routes,
      assets: { entry: "/_client/entry.js", scripts: [], css: [], modulepreload: [], routes: {} },
      host: {
        __hostWrite: (chunk) => {
          out += chunk;
        },
        __hostDone: (error) => (error === undefined ? resolve(out) : reject(error)),
        __goFetch: (_view, key) => load(key),
      },
    })({ url: path, buildId: "b1", views: [{ name: "page", path: path.replace(/\?.*/, "") }] });
  });
  return { html, soFar: () => out };
}

const later = async (value: JsonValue): Promise<JsonValue> => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  return value;
};

describe("a read adapter on the server", () => {
  it("gives the page, its layout and both heads the values Go sent, and starts no subscription", async () => {
    const html = await render("/machines/m1?org=o1", async (key) => values[key] ?? null).html;
    expect(html).toMatch(/<p[^>]*class="fleet"[^>]*>7 sent<\/p>/);
    expect(html).toMatch(/<p[^>]*class="machine"[^>]*>ada sent<\/p>/);
    expect(html).toMatch(/<title[^>]*>ada of 7<\/title>/);
    expect(transport.starts).toEqual([]);
    await expect(html).toMatchFileSnapshot("./fixtures/live-app.html");
  });

  it("holds the shell for a value read outside <Loading>", async () => {
    const html = await render("/machines/m1?org=o1", (key) => later(values[key] ?? null)).html;
    expect(html).toMatch(/<p[^>]*class="machine"[^>]*>ada sent<\/p>/);
    expect(html).toMatch(/<title[^>]*>ada of 7<\/title>/);
    expect(html).not.toContain("loading");
  });

  it("streams a value read inside <Loading> after the shell", async () => {
    let release: ((value: JsonValue) => void) | undefined;
    const value = new Promise<JsonValue>((resolve) => (release = resolve));
    const page = render("/lazy/m1", () => value);
    await later(null);
    expect(page.soFar()).toContain("shell");
    expect(page.soFar()).toContain("waiting");
    expect(page.soFar()).not.toContain("ada");
    release?.(values["machine"] ?? null);
    expect(await page.html).toMatch(/<p[^>]*class="machine"[^>]*>ada<\/p>/);
  });

  it("finishes the page when an optional loader fails", async () => {
    const html = await render("/lazy/m1", () => Promise.reject(new Error("db down"))).html;
    expect(html).toMatch(/<p[^>]*class="machine"[^>]*>none<\/p>/);
  });
});
