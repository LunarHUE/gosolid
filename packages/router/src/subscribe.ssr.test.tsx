// A capability's `subscribe` hook belongs to the browser. Renders
// fixtures/subscribe-app.ts through createServerEntry, into the pages
// subscribe.test.ts hydrates.
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearClientCapabilities, defineClientCapability } from "./capabilities.js";
import { routes } from "./fixtures/subscribe-app.js";
import type { DataRead, JsonValue } from "./index.js";
import { createServerEntry } from "./server.js";

function render(path: string, load: (key: string) => Promise<JsonValue>): Promise<string> {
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
        __goFetch: (_view, key) => load(key),
      },
    })({ url: path, buildId: "b1", views: [{ name: "page", path }] });
  });
}

const pushed: DataRead<string> = { data: () => "pushed", status: () => "success", error: () => undefined, retry: () => {} };

afterEach(clearClientCapabilities);

describe("subscribe on the server", () => {
  it("renders the loader's value in the page and head, without calling the hook", async () => {
    const subscribe = vi.fn<() => DataRead<string>>(() => pushed);
    defineClientCapability("live.get", { subscribe });
    const html = await render("/live/a", async (key) => `server ${key}`);
    expect(subscribe).not.toHaveBeenCalled();
    expect(html).toMatch(/<p[^>]*class="live"[^>]*>server live success<\/p>/);
    expect(html).toMatch(/<title[^>]*>server live<\/title>/);
    expect(html).not.toContain("pushed");
    await expect(html).toMatchFileSnapshot("./fixtures/subscribe.html");
  });

  it("renders a page whose hook reads window", async () => {
    expect(typeof window).toBe("undefined");
    defineClientCapability("live.get", {
      subscribe: () => ({ ...pushed, data: () => window.location.href, status: () => (window.closed ? "error" : "success") }),
    });
    const eager = vi.fn<() => DataRead<string>>(() => {
      window.addEventListener("message", () => {});
      return pushed;
    });
    defineClientCapability("plain.get", { subscribe: eager });
    const html = await render("/live/a", async (key) => `server ${key}`);
    expect(html).toMatch(/<p[^>]*class="live"[^>]*>server live success<\/p>/);
    expect(html).toMatch(/<p[^>]*class="plain"[^>]*>server plain success<\/p>/);
    expect(eager).not.toHaveBeenCalled();
  });

  it("streams a late loader value", async () => {
    defineClientCapability("live.get", { subscribe: () => pushed });
    const html = await render("/late/a", async (key) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return `server ${key}`;
    });
    expect(html).toContain("waiting");
    expect(html).toMatch(/<p[^>]*class="live"[^>]*>server live<\/p>/);
    expect(html).not.toContain("pushed");
    await expect(html).toMatchFileSnapshot("./fixtures/subscribe-late.html");
  });
});
