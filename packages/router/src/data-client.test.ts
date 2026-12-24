import { readFileSync } from "node:fs";
import { flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { Machine } from "./fixtures/app.js";
import {
  createDataClient,
  DataLoadError,
  withChunkSkewFallback,
  type DataClientOptions,
  type DataFetchInit,
  type VersionSkewHandler,
} from "./data.js";

type Fetch = (url: string, init: DataFetchInit) => Promise<Response>;

const contract = (file: string): string => readFileSync(new URL(`../../../contract/${file}`, import.meta.url), "utf8");
const encoder = new TextEncoder();
const match = '{"type":"match","buildId":"b1","route":"machines-detail","params":{"id":"m1"}}\n';
const done = '{"type":"done"}\n';
const dataLine = (key: string, data: unknown): string => `${JSON.stringify({ type: "data", key, ok: true, data })}\n`;

/** A response body the test writes to while the client reads it. */
interface Pipe {
  readonly stream: ReadableStream<Uint8Array>;
  /** Writes bytes. Writes after the reader cancelled are dropped, as a closed socket drops them. */
  push(chunk: string | Uint8Array): void;
  close(): void;
  readonly cancelled: () => boolean;
}

function pipe(): Pipe {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel() {
      cancelled = true;
    },
  });
  return {
    stream,
    push(chunk) {
      if (!cancelled) controller?.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
    },
    close() {
      if (!cancelled) controller?.close();
    },
    cancelled: () => cancelled,
  };
}

function ndjson(body: ReadableStream<Uint8Array> | string, headers: Record<string, string> = {}, status = 200): Response {
  return new Response(body, { status, headers: { "content-type": "application/x-ndjson; charset=utf-8", ...headers } });
}

/** A fetch that answers each call with the next response and records its init. */
function fakeFetch(...responses: Response[]) {
  const inits: DataFetchInit[] = [];
  const urls: string[] = [];
  const fetch = vi.fn<Fetch>((url, init) => {
    urls.push(url);
    inits.push(init);
    const next = responses.shift();
    return next === undefined ? Promise.reject(new Error("no response queued")) : Promise.resolve(next);
  });
  return { fetch, inits, urls };
}

function signalOf(init: DataFetchInit | undefined): { readonly aborted: boolean } {
  if (init?.signal === undefined || init.signal === null) throw new Error("fetch got no signal");
  return init.signal;
}

/** Lets the stream reader run, then commits Solid's pending signal writes. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
}

function client(options: DataClientOptions) {
  return createDataClient({ onVersionSkew: () => {}, ...options });
}

describe("createDataClient", () => {
  it("settles each key as its frame arrives, before the stream closes", async () => {
    const body = pipe();
    const { fetch, urls } = fakeFetch(ndjson(body.stream));
    const data = client({ fetch });
    const summary = data.createDataRead<Machine>("summary");
    const logs = data.createDataRead<string>("logs");
    const loading = data.load("/machines/m1");

    expect(urls).toEqual(["/_data?path=%2Fmachines%2Fm1"]);
    // Split inside the line and inside the two bytes of "ü".
    const line = encoder.encode(dataLine("summary", { id: "m1", hostname: "zürich.lab" }));
    const cut = line.indexOf(0xc3) + 1;
    body.push(match);
    body.push(line.slice(0, cut));
    await settle();
    expect(summary.status()).toBe("pending");

    body.push(line.slice(cut));
    await settle();
    expect(summary.status()).toBe("success");
    expect(summary.data()).toEqual({ id: "m1", hostname: "zürich.lab" });
    expect(summary.error()).toBeUndefined();
    expect(logs.status()).toBe("pending");

    body.push(dataLine("logs", "ok") + done);
    body.close();
    expect(await loading).toEqual({ kind: "done", context: {} });
    flush();
    expect(logs.data()).toBe("ok");
  });

  it("aborts the older load and drops its late frames when a newer one starts", async () => {
    const first = pipe();
    const second = pipe();
    const { fetch, inits } = fakeFetch(ndjson(first.stream), ndjson(second.stream));
    const data = client({ fetch });
    const summary = data.createDataRead<string>("summary");

    const loadA = data.load("/machines/a");
    first.push(match);
    await settle();
    const loadB = data.load("/machines/b");
    await settle();

    expect(signalOf(inits[0]).aborted).toBe(true);
    expect(signalOf(inits[1]).aborted).toBe(false);
    expect(first.cancelled()).toBe(true);
    first.push(dataLine("summary", "from a") + done);
    first.close();
    expect(await loadA).toEqual({ kind: "superseded" });
    flush();
    expect(summary.status()).toBe("pending");

    second.push(match + dataLine("summary", "from b") + done);
    second.close();
    expect(await loadB).toEqual({ kind: "done", context: {} });
    flush();
    expect(summary.data()).toBe("from b");
  });

  it("drops frames of a load superseded before its response arrives", async () => {
    let answer: ((response: Response) => void) | undefined;
    const slow = new Promise<Response>((resolve) => {
      answer = resolve;
    });
    const fetch = vi
      .fn<Fetch>()
      .mockReturnValueOnce(slow)
      .mockResolvedValueOnce(ndjson(match + dataLine("summary", "new") + done));
    const data = client({ fetch });
    const summary = data.createDataRead<string>("summary");

    const old = data.load("/old");
    expect(await data.load("/new")).toEqual({ kind: "done", context: {} });
    answer?.(ndjson(match + dataLine("summary", "old") + done));
    expect(await old).toEqual({ kind: "superseded" });
    flush();
    expect(summary.data()).toBe("new");
  });

  it("falls back to a full load when the X-Build-ID header differs", async () => {
    const onVersionSkew = vi.fn<VersionSkewHandler>();
    const body = pipe();
    const { fetch, inits } = fakeFetch(ndjson(body.stream, { "x-build-id": "b2" }));
    const data = createDataClient({ buildId: "b1", fetch, onVersionSkew });

    expect(await data.load("/machines/m1")).toEqual({ kind: "skew", buildId: "b2" });
    expect(onVersionSkew).toHaveBeenCalledWith("/machines/m1", "b2");
    expect(signalOf(inits[0]).aborted).toBe(true);
  });

  it("falls back to a full load when the match frame's build ID differs", async () => {
    const onVersionSkew = vi.fn<VersionSkewHandler>();
    const { fetch, inits } = fakeFetch(ndjson(contract("data-stream.ndjson")));
    const data = createDataClient({ buildId: "b1", fetch, onVersionSkew });
    const summary = data.createDataRead("summary");

    expect(await data.load("/machines/m1")).toEqual({ kind: "skew", buildId: "dev" });
    expect(onVersionSkew).toHaveBeenCalledWith("/machines/m1", "dev");
    expect(signalOf(inits[0]).aborted).toBe(true);
    flush();
    expect(summary.status()).toBe("pending");
  });

  it("skips the build check without a buildId", async () => {
    const onVersionSkew = vi.fn<VersionSkewHandler>();
    const { fetch } = fakeFetch(ndjson(contract("data-stream.ndjson"), { "x-build-id": "b9" }));
    const data = createDataClient({ fetch, onVersionSkew });
    expect(await data.load("/machines/m1")).toEqual({ kind: "done", context: {} });
    expect(onVersionSkew).not.toHaveBeenCalled();
  });

  it("follows a redirect frame", async () => {
    const onRedirect = vi.fn<(location: string) => void>();
    const { fetch } = fakeFetch(ndjson(contract("data-stream-redirect.ndjson")));
    const data = client({ fetch, onRedirect });
    expect(await data.load("/machines/m1")).toEqual({ kind: "redirect", location: "/auth/login?next=/machines/m1" });
    expect(onRedirect).toHaveBeenCalledWith("/auth/login?next=/machines/m1");
  });

  it("reports a status frame", async () => {
    const onStatus = vi.fn<(status: number) => void>();
    const { fetch } = fakeFetch(ndjson(contract("data-stream-status.ndjson")));
    const data = client({ fetch, onStatus });
    expect(await data.load("/machines/m1")).toEqual({ kind: "status", status: 403 });
    expect(onStatus).toHaveBeenCalledWith(403);
  });

  it("adopts the context frame before any data", async () => {
    const calls: string[] = [];
    const { fetch } = fakeFetch(ndjson(contract("data-stream-context.ndjson")));
    const data = client({
      fetch,
      onContext: (context) => calls.push(`context ${JSON.stringify(context)}`),
      onData: (key) => calls.push(`data ${key}`),
    });
    expect(data.context()).toBeUndefined();
    const viewer = { auth: { viewer: { id: "u1", name: "Ada" } } };
    expect(await data.load("/machines/m1")).toEqual({ kind: "done", context: viewer });
    expect(calls).toEqual([`context ${JSON.stringify(viewer)}`, "data summary"]);
    flush();
    expect(data.context()).toEqual(viewer);
  });

  it("sets the context as soon as its frame arrives", async () => {
    const body = pipe();
    const { fetch } = fakeFetch(ndjson(body.stream));
    const data = client({ fetch });
    const loading = data.load("/org/acme");
    body.push(match + '{"type":"context","context":{"org":"acme"}}\n');
    await settle();
    expect(data.context()).toEqual({ org: "acme" });
    body.push(done);
    body.close();
    expect(await loading).toEqual({ kind: "done", context: { org: "acme" } });
  });

  it("empties the context for a stream without a context frame and keeps it when the middleware says no", async () => {
    const onContext = vi.fn<(context: unknown) => void>();
    const { fetch } = fakeFetch(
      ndjson(contract("data-stream-context.ndjson")),
      ndjson(contract("data-stream-redirect.ndjson")),
      ndjson(contract("data-stream.ndjson")),
      ndjson(match + done),
    );
    const data = client({ fetch, onRedirect: () => {} });
    const watched = client({ fetch, onContext, onRedirect: () => {} });
    await data.load("/machines/m1");
    expect((await data.load("/machines/m1")).kind).toBe("redirect");
    flush();
    expect(data.context()).toEqual({ auth: { viewer: { id: "u1", name: "Ada" } } });
    expect(await data.load("/machines/m1")).toEqual({ kind: "done", context: {} });
    flush();
    expect(data.context()).toEqual({});
    expect(await watched.load("/plain")).toEqual({ kind: "done", context: {} });
    expect(onContext).toHaveBeenCalledOnce();
    expect(onContext).toHaveBeenCalledWith({});
  });

  for (const [name, last] of [
    ["done", done],
    ["redirect", '{"type":"redirect","location":"/auth/login"}\n'],
    ["status", '{"type":"status","status":403}\n'],
  ] as const) {
    it(`leaves the body to finish after a ${name} frame instead of cancelling it`, async () => {
      const body = pipe();
      const { fetch, inits } = fakeFetch(ndjson(body.stream));
      const data = client({ fetch, onRedirect: () => {}, onStatus: () => {} });
      const loading = data.load("/machines/m1");
      body.push(match);
      body.push(last);
      expect((await loading).kind).toBe(name);
      await settle();
      expect(body.cancelled()).toBe(false);
      expect(signalOf(inits[0]).aborted).toBe(false);
      body.close();
      await settle();
      expect(body.cancelled()).toBe(false);
    });
  }

  it("reports the status of a path the server refuses", async () => {
    const onStatus = vi.fn<(status: number) => void>();
    const refused = new Response('{"error":"no_route"}', { status: 404, headers: { "content-type": "application/json" } });
    const { fetch } = fakeFetch(refused);
    const data = client({ fetch, onStatus });
    expect(await data.load("/nowhere")).toEqual({ kind: "status", status: 404 });
    expect(onStatus).toHaveBeenCalledWith(404);
  });

  it("settles a failed key with its safe error, then recovers on retry", async () => {
    const { fetch } = fakeFetch(
      ndjson(contract("data-stream-error.ndjson")),
      ndjson(contract("data-stream.ndjson")),
    );
    const data = client({ fetch });
    const summary = data.createDataRead<Machine>("summary");

    expect(await data.load("/machines/m1")).toEqual({ kind: "done", context: {} });
    flush();
    expect(summary.status()).toBe("error");
    expect(summary.data()).toBeUndefined();
    expect(summary.error()).toBeInstanceOf(DataLoadError);
    expect(summary.error()).toMatchObject({ code: "not_found", message: "gosolid[GS601]: Machine not found" });

    summary.retry();
    flush();
    expect(summary.status()).toBe("pending");
    await vi.waitFor(() => {
      flush();
      expect(summary.status()).toBe("success");
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toBe("/_data?path=%2Fmachines%2Fm1");
    expect(summary.data()).toEqual({ id: "m1", hostname: "m1.lab.internal" });
    expect(summary.error()).toBeUndefined();
  });

  it("keeps the other keys' values while one is retried", async () => {
    const again = pipe();
    const failure = '{"type":"data","key":"flaky","ok":false,"error":{"code":"loader_failed","message":"down"}}\n';
    const { fetch } = fakeFetch(ndjson(match + dataLine("title", "v1") + failure + done), ndjson(again.stream));
    const data = client({ fetch });
    const title = data.createDataRead("title");
    const flaky = data.createDataRead("flaky");
    await data.load("/a");
    flush();

    flaky.retry();
    flush();
    expect(flaky.status()).toBe("pending");
    expect([title.status(), title.data()]).toEqual(["success", "v1"]);

    again.push(match + dataLine("flaky", "up"));
    await settle();
    expect(flaky.data()).toBe("up");
    expect(title.data()).toBe("v1");

    again.push(dataLine("title", "v2") + done);
    again.close();
    await settle();
    expect(title.data()).toBe("v2");
  });

  it("fails only the retried key when a retry breaks off", async () => {
    const { fetch } = fakeFetch(ndjson(match + dataLine("title", "v1") + dataLine("logs", "l1") + done), ndjson(match));
    const data = client({ fetch });
    const title = data.createDataRead("title");
    const logs = data.createDataRead("logs");
    await data.load("/a");
    flush();

    logs.retry();
    await settle();
    expect(logs.error()).toMatchObject({ code: "stream_truncated" });
    expect([title.status(), title.data()]).toEqual(["success", "v1"]);
  });

  it("fails a kept value when a complete retry leaves its key out", async () => {
    const { fetch } = fakeFetch(ndjson(match + dataLine("title", "v1") + dataLine("logs", "l1") + done), ndjson(match + dataLine("logs", "l2") + done));
    const data = client({ fetch });
    const title = data.createDataRead("title");
    const logs = data.createDataRead("logs");
    await data.load("/a");
    flush();

    logs.retry();
    await settle();
    expect(logs.data()).toBe("l2");
    expect(title.error()).toMatchObject({ code: "key_missing" });
  });

  it("starts every key over on a load that isn't a retry", async () => {
    const { fetch } = fakeFetch(ndjson(match + dataLine("title", "a") + done), ndjson(pipe().stream));
    const data = client({ fetch });
    const title = data.createDataRead("title");
    await data.load("/a");
    void data.load("/b");
    flush();
    expect(title.status()).toBe("pending");
    expect(title.data()).toBeUndefined();
    data.abort();
  });

  it("fails keys the stream never sent", async () => {
    const { fetch } = fakeFetch(ndjson(match + done), ndjson(match), ndjson(`${match}{"type":"data"}\n`));
    const data = client({ fetch });
    const summary = data.createDataRead("summary");

    await data.load("/a");
    flush();
    expect(summary.error()).toMatchObject({ code: "key_missing" });

    expect(await data.load("/a")).toMatchObject({ kind: "failed", error: { code: "stream_truncated" } });
    flush();
    expect(summary.error()).toMatchObject({ code: "stream_truncated" });

    expect(await data.load("/a")).toMatchObject({ kind: "failed", error: { code: "bad_frame" } });
  });

  it("reports a failed request", async () => {
    const data = client({ fetch: () => Promise.reject(new TypeError("offline")) });
    const summary = data.createDataRead("summary");
    expect(await data.load("/a")).toMatchObject({ kind: "failed", error: { code: "network_error" } });
    // A read made after the load ended has the failure too.
    expect(data.createDataRead("late").error()).toMatchObject({ code: "network_error" });
    flush();
    expect(summary.status()).toBe("error");
  });

  it("seeds a key without a request", () => {
    const fetch = vi.fn<Fetch>();
    const data = client({ fetch, endpoint: "/custom" });
    data.seed("summary", { id: "m1", hostname: "m1.lab.internal" });
    const summary = data.createDataRead<Machine>("summary");
    flush();
    expect(summary.status()).toBe("success");
    expect(summary.data()).toEqual({ id: "m1", hostname: "m1.lab.internal" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("uses the configured endpoint", async () => {
    const { fetch, urls } = fakeFetch(ndjson(match + done));
    await client({ fetch, endpoint: "/api/_data" }).load("/x?tab=logs");
    expect(urls).toEqual(["/api/_data?path=%2Fx%3Ftab%3Dlogs"]);
  });

  it("asks the server to skip layout levels and keeps their seeded reads", async () => {
    const { fetch, urls } = fakeFetch(ndjson(match + dataLine("summary", "page") + done), ndjson(match + done));
    const data = client({ fetch });
    data.seed("$layout[1].orgs", ["o1"]);
    data.seed("$layout[0].viewer", "ada");
    const orgs = data.createDataRead("$layout[1].orgs");
    const viewer = data.createDataRead("$layout[0].viewer");
    const result = await data.load("/orgs", [1]);
    flush();
    expect(urls).toEqual(["/_data?path=%2Forgs&skip=1"]);
    expect(result.kind).toBe("done");
    expect(orgs.data()).toEqual(["o1"]);
    expect(orgs.status()).toBe("success");
    // A level the load didn't skip had to come from the stream, and didn't.
    expect(viewer.status()).toBe("error");
    expect(viewer.error()).toEqual(new DataLoadError("key_missing"));
  });
});

describe("withChunkSkewFallback", () => {
  it("returns the chunk when it loads", async () => {
    const onVersionSkew = vi.fn<VersionSkewHandler>();
    const chunk = await withChunkSkewFallback(() => import("./ndjson.js"), "/machines/m1", onVersionSkew);
    expect(chunk.readNDJSON).toBeTypeOf("function");
    expect(onVersionSkew).not.toHaveBeenCalled();
  });

  it("falls back to a full load when a dynamic import fails", async () => {
    const onVersionSkew = vi.fn<VersionSkewHandler>();
    const missing = "./chunk-from-an-old-build.js";
    await expect(withChunkSkewFallback(() => import(/* @vite-ignore */ missing), "/machines/m1", onVersionSkew)).rejects.toBeInstanceOf(Error);
    expect(onVersionSkew).toHaveBeenCalledWith("/machines/m1");
  });
});
