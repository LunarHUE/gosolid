import { describe, expect, it, vi } from "vitest";
import { createSharedDataCache, type SharedDataCache } from "./cache.js";

function respond(data: readonly object[] = []): Response {
  const lines = [{ type: "match", buildId: "b1", route: "/", params: {} }, ...data, { type: "done" }];
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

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

  it("loads again after the ttl", () => {
    const { cache, fetch, tick } = setup();
    cache.prefetch("/m1");
    tick(101);
    expect(cache.has("/m1")).toBe(false);
    cache.acquire("/m1");
    expect(fetch).toHaveBeenCalledTimes(2);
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
});
