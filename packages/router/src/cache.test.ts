import { describe, expect, it, vi } from "vitest";
import { createSharedDataCache } from "./cache.js";

function respond(): Response {
  const lines = [{ type: "match", buildId: "b1", route: "/", params: {} }, { type: "done" }];
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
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

  it("refreshes held entries and drops the rest", () => {
    const { cache, fetch } = setup();
    cache.acquire("/m1");
    cache.prefetch("/m2");
    cache.refresh();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/_data?path=%2Fm1", "/_data?path=%2Fm2", "/_data?path=%2Fm1"]);
    expect(cache.has("/m2")).toBe(false);
  });
});
