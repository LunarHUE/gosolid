import { Agent, createServer as createHttpServer, get, type IncomingMessage, type RequestListener, type Server } from "node:http";
import { connect, constants, createServer as createHttp2Server } from "node:http2";
import { createServer } from "vite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goServerProxy } from "./dev.js";

/** What a client saw of a response: whether it ended properly or was cut. */
interface Seen {
  readonly status: number | undefined;
  readonly body: string;
  readonly complete: boolean;
}

const read = (res: IncomingMessage): Promise<Seen> =>
  new Promise((done) => {
    let body = "";
    res.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
    res.on("error", () => undefined);
    res.on("close", () => done({ status: res.statusCode, body, complete: res.complete }));
  });

const request = (url: string): Promise<Seen> =>
  new Promise((done, fail) => {
    get(url, { agent: new Agent({ keepAlive: false }) }, (res) => void read(res).then(done)).on("error", fail);
  });

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

describe("goServerProxy responses", () => {
  const cleanup: (() => Promise<unknown> | void)[] = [];
  afterEach(async () => {
    // Close in the reverse order of opening.
    let step = cleanup.pop();
    while (step !== undefined) {
      await step();
      step = cleanup.pop();
    }
  });

  const listen = async (server: Server | ReturnType<typeof createHttp2Server>): Promise<string> => {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanup.push(() => {
      if ("closeAllConnections" in server) server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    });
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("the test server has no port");
    return `http://127.0.0.1:${address.port}`;
  };

  const start = async (go: RequestListener, timeout?: number) => {
    const target = await listen(createHttpServer(go));
    const vite = await createServer({
      configFile: false,
      logLevel: "silent",
      server: { middlewareMode: true, ws: false, watch: null, proxy: goServerProxy(target, undefined, timeout) },
    });
    cleanup.push(() => vite.close());
    return vite.middlewares;
  };

  it.each([
    ["chunked", {}],
    ["fixed-length", { "content-length": "100" }],
  ])("cuts the client off when Go cuts a %s response", async (_name, headers) => {
    const url = await listen(
      createHttpServer(
        await start((_req, res) => {
          res.writeHead(200, headers);
          res.write("partial");
          setTimeout(() => res.destroy(), 20);
        }),
      ),
    );
    expect(await request(url)).toEqual({ status: 200, body: "partial", complete: false });
  });

  it("resets an HTTP/2 client's stream with an error when Go cuts a response", async () => {
    const middlewares = await start((_req, res) => {
      res.write("partial");
      setTimeout(() => res.destroy(), 20);
    });
    // Vite serves HTTP/2 through the same middlewares, typed for HTTP/1.
    const http2 = createHttp2Server();
    http2.on("request", middlewares);
    const url = await listen(http2);
    const session = connect(url);
    cleanup.push(() => session.destroy());
    const stream = session.request({ ":path": "/" });
    stream.on("error", () => undefined).resume();
    await new Promise<void>((done) => stream.on("close", done));
    expect(stream.rstCode).toBe(constants.NGHTTP2_INTERNAL_ERROR);
  });

  it.each(["GET", "POST"])("closes a late Go response after an HTTP/2 client cancels %s before headers", async (method) => {
    const closed = vi.fn<() => void>();
    const received = vi.fn<RequestListener>();
    const middlewares = await start(received);
    const http2 = createHttp2Server();
    const cancelled = new Promise<void>((done) => {
      http2.once("request", (_req, res) => res.once("close", done));
    });
    http2.on("request", middlewares);
    const session = connect(await listen(http2));
    cleanup.push(() => session.destroy());
    const stream = session.request({ ":path": "/", ":method": method }, { endStream: true });
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce());
    const response = received.mock.calls[0]?.[1];
    if (!response) throw new Error("missing upstream response");
    response.on("close", closed);
    stream.close(constants.NGHTTP2_CANCEL);
    await cancelled;
    response.write("partial");
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it("closes a quiet Go response when an HTTP/2 client cancels its stream", async () => {
    const closed = vi.fn<() => void>();
    const middlewares = await start((_req, res) => {
      res.on("close", closed);
      res.write("partial");
    }, 1000);
    const http2 = createHttp2Server();
    http2.on("request", middlewares);
    const session = connect(await listen(http2));
    cleanup.push(() => session.destroy());
    const stream = session.request({ ":path": "/" });
    await new Promise<void>((done, fail) => {
      stream.once("data", () => done()).once("error", fail);
    });
    await wait(1500);
    expect(closed).not.toHaveBeenCalled();
    stream.close(constants.NGHTTP2_CANCEL);
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it("keeps a response open while it is quiet for longer than the timeout", async () => {
    const url = await listen(
      createHttpServer(
        await start((_req, res) => {
          res.write("one ");
          setTimeout(() => res.end("two"), 1500);
        }, 1000),
      ),
    );
    expect(await request(url)).toEqual({ status: 200, body: "one two", complete: true });
  });

  it("answers 502 and drops the request when Go sends no headers in time", async () => {
    const closed = vi.fn<() => void>();
    const url = await listen(
      createHttpServer(
        await start((_req, res) => {
          res.on("close", closed);
        }, 100),
      ),
    );
    expect(await request(url)).toEqual({ status: 502, body: "", complete: true });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });

  it("drops the request to Go when the client leaves mid-response", async () => {
    const closed = vi.fn<() => void>();
    const url = await listen(
      createHttpServer(
        await start((_req, res) => {
          res.on("close", closed);
          res.write("partial");
        }, 1000),
      ),
    );
    const res = await new Promise<IncomingMessage>((done, fail) => {
      get(url, done).on("error", fail);
    });
    // Past the timeout, so only the client leaving can close it.
    await wait(1500);
    expect(closed).not.toHaveBeenCalled();
    res.destroy();
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce());
  });
});
