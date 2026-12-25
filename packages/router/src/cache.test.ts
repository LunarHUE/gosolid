import { describe, expect, it, vi } from "vitest";
import { adoptLayouts, createSharedDataCache, type AcquireOptions, type SharedDataCache } from "./cache.js";

function respond(data: readonly object[] = []): Response {
  const lines = [{ type: "match", buildId: "b1", route: "/", params: {} }, ...data, { type: "done" }];
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

/** The layout levels a `/_data` request asks Go to skip. */
const skipped = (url = ""): string | null => new URL(url, "http://x").searchParams.get("skip");

/** A promise and the function that resolves it. */
function deferred<T>(): { readonly promise: Promise<T>; readonly resolve: (value: T) => void } {
  const box: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((done) => {
    box.resolve = done;
  });
  return { promise, resolve: (value) => box.resolve?.(value) };
}

function setup() {
  let time = 0;
  const fetch = vi.fn<(url: string) => Promise<Response>>(() => Promise.resolve(respond()));
  const cache = createSharedDataCache({ fetch, ttl: 100, now: () => time });
  return { cache, fetch, tick: (ms: number) => (time += ms) };
}

describe("createSharedDataCache", () => {
  it("shares one load per path between holders", () => {
    const { cache, fetch } = setup();
    const a = cache.acquire("/m1");
    const b = cache.acquire("/m1");
    expect(a).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps a released or prefetched entry fresh for the ttl", () => {
    const { cache, fetch, tick } = setup();
    cache.prefetch("/m1");
    tick(50);
    cache.release(cache.acquire("/m1"));
    tick(99);
    expect(cache.has("/m1")).toBe(true);
    cache.acquire("/m1");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps query scopes distinct from real ids ending in encoded hashes", () => {
    const { cache } = setup();
    const hashes = cache.acquire("/items/x%23%23");
    const plain = cache.acquire("/items/x", { fullPath: "/items/x##" });
    expect(plain).not.toBe(hashes);
    expect(plain.path).toBe("/items/x");
  });

  it("never serves a scoped seed to an encoded pathname", () => {
    const { cache } = setup();
    const fullPath = "/items/x##?tenant=a";
    cache.seed("/items/x", { rows: "A" }, {}, undefined, fullPath);
    const seeded = cache.acquire("/items/x", { fullPath });
    expect(cache.acquire("/items/x%23%23?tenant=a")).not.toBe(seeded);
  });

  it("gives an entry seeded for one whole query to that query alone", () => {
    const { cache, fetch, tick } = setup();
    const layouts = [{ id: "root", keys: ["org"] }];
    cache.seed("/m1?q=1", { "$layout[0].org": "A", rows: "A" }, {}, undefined, "/m1?q=1&tenant=a");
    const a = cache.acquire("/m1?q=1", { layouts, fullPath: "/m1?q=1&tenant=a" });
    expect(a.values.get("rows")).toBe("A");
    expect(fetch).not.toHaveBeenCalled();

    cache.prefetch("/m1?q=1", { layouts, fullPath: "/m1?q=1&tenant=b" });
    const b = cache.acquire("/m1?q=1", { layouts, shown: a, keepValues: true, fullPath: "/m1?q=1&tenant=b" });
    expect(b).not.toBe(a);
    expect(b.client.createDataRead("rows").data()).toBeUndefined();
    expect(b.client.createDataRead("$layout[0].org").data()).toBeUndefined();
    expect(skipped(fetch.mock.lastCall?.[0])).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cache.acquire("/m1?q=1")).toBe(b);

    // It goes stale as any other, and the path's own entry takes its place.
    cache.release(a);
    tick(99);
    expect(cache.acquire("/m1?q=1", { fullPath: "/m1?q=1&tenant=a" })).toBe(a);
    cache.release(a);
    tick(100);
    expect(cache.acquire("/m1?q=1", { fullPath: "/m1?q=1&tenant=a" })).toBe(b);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reloads such an entry in place only while a view holds it", () => {
    const { cache, fetch, tick } = setup();
    const [path, fullPath] = ["/m1?q=1", "/m1?q=1#?q=1&tenant=a"];
    cache.seed(path, { rows: "A" }, {}, undefined, fullPath);
    const a = cache.acquire(path, { fullPath });
    cache.invalidate("/m1");
    const again = cache.acquire(path, { fullPath, keepValues: true });
    expect(again).not.toBe(a);
    expect(again.client.createDataRead("rows").data()).toBe("A");
    expect(fetch).toHaveBeenCalledTimes(1);

    cache.release(again);
    tick(100);
    const own = cache.acquire(path, { fullPath, keepValues: true });
    expect(own.client.createDataRead("rows").data()).toBeUndefined();
    expect(cache.acquire(path)).toBe(own);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("loads again after the ttl", () => {
    const { cache, fetch, tick } = setup();
    cache.prefetch("/m1");
    tick(101);
    expect(cache.has("/m1")).toBe(false);
    cache.acquire("/m1");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("stays fresh until the last of several holders lets go", () => {
    const { cache, tick } = setup();
    const entry = cache.acquire("/m1");
    cache.acquire("/m1");
    cache.release(entry);
    tick(1000);
    expect(cache.has("/m1")).toBe(true);
    cache.release(entry);
    tick(99);
    expect(cache.has("/m1")).toBe(true);
    tick(1);
    expect(cache.has("/m1")).toBe(false);
  });

  it("lets a page expire while its layouts are retained, unless another view holds it", () => {
    const { cache, tick } = setup();
    const entry = cache.acquire("/m1");
    cache.acquire("/m1");
    const letGo = cache.retainLayouts?.(entry, 1);
    cache.release(entry);
    tick(1000);
    expect(cache.has("/m1")).toBe(true);
    cache.release(entry);
    tick(100);
    expect(cache.has("/m1")).toBe(false);
    letGo?.();
    expect(cache.has("/m1")).toBe(false);
  });

  it("refreshes an entry whose layouts are retained, also after a newer one replaced it", () => {
    const { cache, fetch, tick } = setup();
    const entry = cache.acquire("/m1");
    const letGo = cache.retainLayouts?.(entry, 1);
    cache.release(entry);
    tick(100);
    expect(cache.acquire("/m1")).not.toBe(entry);
    fetch.mockClear();
    cache.refresh();
    expect(fetch).toHaveBeenCalledTimes(2);
    letGo?.();
    letGo?.();
    fetch.mockClear();
    cache.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("seeds values without a request, and acquire(load: false) never fetches", () => {
    const { cache, fetch } = setup();
    cache.seed("/m1", { summary: { hostname: "m1" } });
    const entry = cache.acquire("/m1");
    expect(entry.values.get("summary")).toEqual({ hostname: "m1" });
    cache.acquire("/m2", { load: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("streams values in as their promises resolve, without a request", async () => {
    const { cache, fetch } = setup();
    const { promise: slow, resolve: finish } = deferred<number>();
    cache.stream("/m1", { fast: Promise.resolve("ok"), slow, broken: Promise.reject(new Error("loader_failed")) });
    const entry = cache.acquire("/m1", { load: false });
    expect(entry.values.size).toBe(0);
    expect(await entry.streaming.get("fast")).toBe("ok");
    expect(entry.values.get("fast")).toBe("ok");
    expect(entry.client.createDataRead("fast").data()).toBe("ok");
    finish(2);
    expect(await entry.streaming.get("slow")).toBe(2);
    await expect(entry.streaming.get("broken")).rejects.toThrow("loader_failed");
    expect(entry.values.has("broken")).toBe(false);
    // Keys that landed leave `streaming`; a failed one stays.
    expect([...entry.streaming.keys()]).toEqual(["broken"]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("refreshes held entries and drops the rest", () => {
    const { cache, fetch } = setup();
    cache.acquire("/m1");
    cache.prefetch("/m2");
    cache.refresh();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/_data?path=%2Fm1", "/_data?path=%2Fm2", "/_data?path=%2Fm1"]);
    expect(cache.has("/m2")).toBe(false);
  });

  describe("a failed key", () => {
    const failing = { type: "data", key: "a", ok: false, error: { code: "loader_failed", message: "loader_failed" } };
    const healthy = { type: "data", key: "a", ok: true, data: 1 };

    it.each([
      ["a preload", (cache: SharedDataCache) => void cache.prefetch("/m1")],
      ["a visit", (cache: SharedDataCache) => cache.release(cache.acquire("/m1"))],
    ])("is not reused after %s", async (_, visit) => {
      const { cache, fetch } = setup();
      fetch.mockImplementationOnce(() => Promise.resolve(respond([failing])));
      fetch.mockImplementationOnce(() => Promise.resolve(respond([healthy])));
      visit(cache);
      await settle();
      expect(cache.has("/m1")).toBe(false);
      const entry = cache.acquire("/m1");
      await settle();
      expect(entry.values.get("a")).toBe(1);
      cache.release(entry);
      cache.acquire("/m1");
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it("stays with the views that show it, and goes with the last", async () => {
      const { cache, fetch } = setup();
      fetch.mockImplementation(() => Promise.resolve(respond([failing])));
      const entry = cache.acquire("/m1");
      await settle();
      expect(cache.acquire("/m1")).toBe(entry);
      cache.release(entry);
      expect(cache.has("/m1")).toBe(true);
      cache.release(entry);
      expect(cache.has("/m1")).toBe(false);
      expect(fetch).toHaveBeenCalledTimes(1);
    });

    it("is reused once a retry loaded it", async () => {
      const { cache, fetch } = setup();
      fetch.mockImplementationOnce(() => Promise.resolve(respond([failing])));
      const entry = cache.acquire("/m1");
      await settle();
      fetch.mockImplementationOnce(() => Promise.resolve(respond([healthy])));
      entry.client.createDataRead("a").retry();
      await settle();
      cache.release(entry);
      expect(cache.has("/m1")).toBe(true);
    });

    it("from the server's HTML hydrates without a request, and loads on the next visit", () => {
      const { cache, fetch } = setup();
      cache.seed("/m1", { b: 2 }, { a: "not_found" });
      const entry = cache.acquire("/m1");
      expect(entry.client.createDataRead("a").status()).toBe("error");
      expect(fetch).not.toHaveBeenCalled();
      cache.release(entry);
      cache.acquire("/m1");
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });

  describe("a shared layout", () => {
    const key = "$layout[0].b";
    const layouts = [{ id: "shop", keys: ["b"] }];
    const good = (data: unknown, name = key): object => ({ type: "data", key: name, ok: true, data });
    const bad = (name = key): object => ({ type: "data", key: name, ok: false, error: { code: "loader_failed", message: "loader_failed" } });
    /** Visits `path` with Go answering `data`, and returns the entry, still held. */
    const visiting = ({ cache, fetch }: ReturnType<typeof setup>) => async (path: string, data: readonly object[], levels: AcquireOptions["layouts"] = layouts) => {
      fetch.mockImplementationOnce(() => Promise.resolve(respond(data)));
      const entry = cache.acquire(path, { layouts: levels });
      await settle();
      return entry;
    };

    it.each([
      ["while the failed route is on screen", false, 0],
      ["after leaving the failed route", true, 0],
      ["within the ttl of the old value", false, 50],
    ])("loads again after its loader failed: %s", async (_, leave, early) => {
      const app = setup();
      const visit = visiting(app);
      app.cache.release(await visit("/one", [good("b1")]));
      app.tick(101 - early);
      const failed = await visit(early > 0 ? "/three" : "/one", [bad()], early > 0 ? undefined : layouts);
      if (early > 0) app.cache.acquire("/three", { layouts });
      if (leave) app.cache.release(failed);
      const two = await visit("/two", [good("b2")]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
      expect(two.client.createDataRead(key).data()).toBe("b2");
    });

    it("loads again when only one of its keys failed, or hasn't arrived yet", async () => {
      const both = [{ id: "shop", keys: ["a", "b"] }];
      for (const second of [[good("a2", "$layout[0].a"), bad()], [good("a2", "$layout[0].a")]]) {
        const app = setup();
        const visit = visiting(app);
        app.cache.release(await visit("/one", [good("a1", "$layout[0].a"), good("b1")], both));
        app.tick(101);
        await visit("/one", second, both);
        await visit("/two", [], both);
        expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
      }
    });

    it("loads again while a route on screen is still loading it", async () => {
      const app = setup();
      const visit = visiting(app);
      app.cache.release(await visit("/one", [good("b1")]));
      app.tick(101);
      app.fetch.mockImplementationOnce(() => new Promise(() => {}));
      app.cache.acquire("/one", { layouts });
      await visit("/two", [good("b2")]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
    });

    it("loads again after the whole request failed", async () => {
      const app = setup();
      const visit = visiting(app);
      app.cache.release(await visit("/one", [good("b1")]));
      app.tick(101);
      app.fetch.mockImplementationOnce(() => Promise.reject(new Error("offline")));
      app.cache.acquire("/one", { layouts });
      await settle();
      await visit("/two", [good("b2")]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
    });

    it("takes a cached sibling with the value from before the failure out of use", async () => {
      const app = setup();
      const visit = visiting(app);
      app.cache.release(await visit("/one", [good("b1")]));
      const two = await visit("/two", []);
      app.fetch.mockImplementationOnce(() => Promise.resolve(respond([bad()])));
      two.client.createDataRead(key).retry();
      await settle();
      const one = await visit("/one", [good("b2")]);
      expect(one.client.createDataRead(key).data()).toBe("b2");
    });

    it("is reused while on screen, past the ttl, and by a preload", async () => {
      const app = setup();
      const visit = visiting(app);
      await visit("/one", [good("b1")]);
      app.tick(500);
      app.cache.prefetch("/two", { layouts });
      await settle();
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBe("0");
      expect(app.cache.acquire("/two", { layouts }).client.createDataRead(key).data()).toBe("b1");
      expect(app.fetch).toHaveBeenCalledTimes(2);
    });

    it("doesn't take in a load that began before an invalidation", async () => {
      const app = setup();
      const visit = visiting(app);
      const slow = deferred<Response>();
      app.fetch.mockImplementationOnce(() => slow.promise);
      app.cache.acquire("/one", { layouts });
      app.cache.invalidate();
      slow.resolve(respond([good("b1")]));
      await settle();
      await visit("/two", [good("b2")]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
    });

    it("keeps to its own id when another org's fails", async () => {
      const app = setup();
      const visit = visiting(app);
      await visit("/a/one", [good("A")], [{ id: "org a", keys: ["b"] }]);
      await visit("/b/one", [bad()], [{ id: "org b", keys: ["b"] }]);
      const a = await visit("/a/two", [], [{ id: "org a", keys: ["b"] }]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBe("0");
      expect(a.client.createDataRead(key).data()).toBe("A");
      await visit("/b/two", [good("B")], [{ id: "org b", keys: ["b"] }]);
      expect(skipped(app.fetch.mock.lastCall?.[0])).toBeNull();
    });

    it.each([
      ["a retry", (app: ReturnType<typeof setup>, visit: ReturnType<typeof visiting>) => async () => {
        const two = await visit("/two", []);
        app.fetch.mockImplementationOnce(() => Promise.resolve(respond([good("b2")])));
        two.client.createDataRead(key).retry();
      }],
      ["a route that loaded it before its layouts were known", (_app: unknown, visit: ReturnType<typeof visiting>) => async () => {
        const two = await visit("/two", [good("b2")], undefined);
        adoptLayouts(two, layouts);
      }],
    ])("hands a cached sibling the newer value of %s, without a request", async (_, newer) => {
      const app = setup();
      const visit = visiting(app);
      const one = await visit("/one", [good("b1")]);
      app.cache.release(one);
      await newer(app, visit)();
      await settle();
      const calls = app.fetch.mock.calls.length;
      expect(app.cache.acquire("/one", { layouts })).toBe(one);
      await settle();
      expect(one.client.createDataRead(key).data()).toBe("b2");
      expect(one.values.get(key)).toBe("b2");
      expect(app.fetch).toHaveBeenCalledTimes(calls);
    });

    it("ignores an older load that lands last, whether it brings a value or a failure", async () => {
      for (const late of [good("b1"), bad()]) {
        const app = setup();
        const visit = visiting(app);
        const slow = deferred<Response>();
        app.fetch.mockImplementationOnce(() => slow.promise);
        const one = app.cache.prefetch("/one", { layouts });
        await visit("/two", [good("b2")]);
        slow.resolve(respond([late]));
        await settle();
        expect(app.cache.acquire("/one", { layouts })).toBe(one);
        expect(one.client.createDataRead(key).data()).toBe("b2");
        await visit("/three", []);
        expect(skipped(app.fetch.mock.lastCall?.[0])).toBe("0");
      }
    });

    it("gives a preload still waiting on its middleware no value that looks like its own", async () => {
      const app = setup();
      const visit = visiting(app);
      app.fetch.mockImplementationOnce(() => new Promise(() => {}));
      app.cache.prefetch("/one", { layouts });
      await visit("/two", [good("b2")]);
      expect(app.cache.acquire("/one", { layouts }).values.size).toBe(0);
    });

    it("never hands one org's cached route another's newer value", async () => {
      const app = setup();
      const visit = visiting(app);
      const a = await visit("/a/one", [good("A")], [{ id: "org a", keys: ["b"] }]);
      app.cache.release(a);
      await visit("/b/one", [good("B")], [{ id: "org b", keys: ["b"] }]);
      app.cache.acquire("/a/one", { layouts: [{ id: "org a", keys: ["b"] }] });
      await settle();
      expect(a.client.createDataRead(key).data()).toBe("A");
    });
  });
});
