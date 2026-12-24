// @vitest-environment jsdom
// Loads whose keys finish at different times: a retry, a revalidation and a
// navigation each show a key as it arrives and end with the last one.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, Loading, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { DataRead } from "./index.js";
import {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useNavigation,
  useRouter,
  type ClientRoute,
  type Navigation,
  type RouteModule,
  type Router,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

/** One `/_data` request, which the test answers frame by frame. */
interface Request {
  readonly path: string;
  readonly skip: string | null;
  data(key: string, value: string): void;
  fail(key: string): void;
  done(): void;
  /** The middleware stops it. */
  status(status: number): void;
  redirect(): void;
  /** Breaks the response off. */
  cut(): void;
}

function fakeServer() {
  const requests: Request[] = [];
  const fetch = (url: string): Promise<Response> => {
    const params = new URL(url, "http://x").searchParams;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
    let open = true;
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      cancel: () => {
        open = false;
      },
    });
    const send = (frame: unknown): void => {
      if (open) controller?.enqueue(new TextEncoder().encode(`${JSON.stringify(frame)}\n`));
    };
    const cut = (): void => {
      if (open) controller?.close();
      open = false;
    };
    send({ type: "match", buildId: "dev", route: "/", params: {} });
    requests.push({
      path: params.get("path") ?? "",
      skip: params.get("skip"),
      data: (key, data) => send({ type: "data", key, ok: true, data }),
      fail: (key) => send({ type: "data", key, ok: false, error: { code: "loader_failed", message: "down" } }),
      done: () => {
        send({ type: "done" });
        cut();
      },
      status: (status) => {
        send({ type: "status", status });
        cut();
      },
      redirect: () => {
        send({ type: "redirect", location: "/login" });
        cut();
      },
      cut,
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
  };
  const at = (index: number): Request => {
    const found = requests.at(index);
    if (found === undefined) throw new Error("no such request");
    return found;
  };
  return { fetch, requests, last: () => at(-1) };
}

/** Answers every key of `request` with the values of `version`. */
function answer(request: Request, version: string): void {
  request.data(VIEWER, `ada ${version}`);
  request.data("title", `title ${version}`);
  request.data("flaky", `flaky ${version}`);
  request.done();
}

/** Whether `promise` has resolved, now. */
function watch(promise: Promise<void> | undefined): () => boolean {
  let resolved = false;
  void promise?.then(() => (resolved = true));
  return () => resolved;
}

const alert = (): string | null | undefined => document.querySelector("[role=alert]")?.textContent;

const captured: { router?: Router; navigation?: Navigation; flaky?: DataRead<string> } = {};

const show = (read: DataRead<string>): string => read.data() ?? read.status();

const layout: RouteModule = {
  default: (props: { readonly data: { readonly viewer: DataRead<string> }; readonly children?: JSX.Element }) => [
    el("h1", {
      get children() {
        return show(props.data.viewer);
      },
    }),
    props.children,
  ],
  route: { data: { viewer: { capability: "viewer.get", input: {} } } },
};

const page: RouteModule = {
  default: (props: { readonly data: { readonly title: DataRead<string>; readonly flaky: DataRead<string> } }) => {
    captured.flaky = {
      data: () => props.data.flaky.data(),
      status: () => props.data.flaky.status(),
      error: () => props.data.flaky.error(),
      retry: () => props.data.flaky.retry(),
    };
    return [
      createComponent(Loading, {
        fallback: "fallback",
        get children() {
          return el("h2", {
            get children() {
              return show(props.data.title);
            },
          });
        },
      }),
      el("p", {
        get children() {
          return show(props.data.flaky);
        },
      }),
    ];
  },
  route: { data: { title: { capability: "title.get", input: {} }, flaky: { capability: "flaky.get", input: {}, optional: true } } },
};

const routes: readonly ClientRoute[] = [
  { id: "/a", path: "/a", layouts: [layout], page },
  { id: "/b", path: "/b", layouts: [layout], page },
  { id: "/items/[id]", path: "/items/{id}", page },
];

const VIEWER = "$layout[0].viewer";

function Probe(): JSX.Element {
  captured.router = useRouter();
  captured.navigation = useNavigation();
  return null;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

let cleanup: (() => void) | undefined;

/** Mounts `/a` with every key loaded, `flaky` as given. */
async function mount(flaky: "ok" | "down" = "ok", now: () => number = Date.now) {
  const server = fakeServer();
  const history = createMemoryHistory(["/a"]);
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: createSharedDataCache({ fetch: server.fetch, now }),
        history,
        get children() {
          return [createComponent(Probe, {}), createComponent(RouterView, {})];
        },
      }),
    container,
  );
  cleanup = dispose;
  const first = server.last();
  first.data(VIEWER, "ada 1");
  first.data("title", "title 1");
  if (flaky === "ok") first.data("flaky", "flaky 1");
  else first.fail("flaky");
  first.done();
  await settle();
  const text = (): string => ["h1", "h2", "p"].map((tag) => container.querySelector(tag)?.textContent ?? "-").join(" | ");
  return { server, history, text, container, dispose };
}

/** Mounts a page at `path` and a drawer at `drawer`, both loaded. */
async function mountItems(path: string, drawer: string) {
  window.history.replaceState(null, "", `${path}?p=${encodeURIComponent(drawer)}`);
  const server = fakeServer();
  const history = createBrowserHistory();
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        history,
        cache: createSharedDataCache({ fetch: server.fetch }),
        get children() {
          return [createComponent(Probe, {}), createComponent(RouterView, {}), createComponent(RouterView, { name: "drawer", history: createQueryViewHistory(history, "p") })];
        },
      }),
    document.createElement("div"),
  );
  cleanup = () => {
    dispose();
    history.dispose();
    window.history.replaceState(null, "", "/");
  };
  for (const request of server.requests) answer(request, "1");
  await settle();
  /** What `revalidate(scope)` asks Go for. */
  const asks = async (scope: string): Promise<readonly string[]> => {
    const before = server.requests.length;
    const done = captured.router?.revalidate(scope);
    await settle();
    const sent = server.requests.slice(before);
    for (const request of sent) answer(request, "2");
    await done;
    return sent.map((request) => request.path);
  };
  return { asks };
}

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  delete captured.router;
  delete captured.navigation;
  delete captured.flaky;
});

describe("useNavigation()", () => {
  it("clears a retained handle when the view unmounts between answers", async () => {
    const { server, history, dispose } = await mount();
    const view = captured.router?.view();
    await history.push("/b");
    await settle();
    server.last().data("flaky", "flaky b");
    await settle();
    expect(view?.pending()?.pathname).toBe("/b");
    dispose();
    await settle();
    expect(view?.pending()).toBeUndefined();
  });

  it("is loading until the last loader answers, while the page shows each key", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    await settle();
    expect(captured.navigation?.state()).toBe("loading");
    // The layout's value is in hand, so only the page's keys load.
    expect(server.last()).toMatchObject({ path: "/b", skip: "0" });

    server.last().data("flaky", "flaky b");
    await settle();
    expect(captured.router?.view()?.location().pathname).toBe("/b");
    expect(text()).toContain("ada 1 | ");
    expect(text()).toContain(" | flaky b");
    expect(text()).not.toContain("title 1");
    expect(captured.navigation?.state()).toBe("loading");
    expect(captured.navigation?.target()?.pathname).toBe("/b");

    server.last().data("title", "title b");
    server.last().done();
    await settle();
    expect(text()).toBe("ada 1 | title b | flaky b");
    expect(captured.navigation?.state()).toBe("idle");
    expect(captured.navigation?.target()).toBeUndefined();
  });

  it("is loading while a preload the view took over still runs", async () => {
    const { server, history } = await mount();
    captured.router?.cache.prefetch("/b");
    server.last().data("flaky", "flaky b");
    await settle();
    expect(captured.navigation?.state()).toBe("idle");

    await history.push("/b");
    await settle();
    expect(server.requests).toHaveLength(2);
    expect(captured.navigation?.state()).toBe("loading");
    server.last().data(VIEWER, "ada b");
    server.last().data("title", "title b");
    server.last().done();
    await settle();
    expect(captured.navigation?.state()).toBe("idle");
  });

  it("goes idle when the request breaks off or a cached page takes over", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    server.last().data("flaky", "flaky b");
    await settle();
    await history.push("/a");
    await settle();
    expect(captured.navigation?.state()).toBe("idle");
    expect(text()).toBe("ada 1 | title 1 | flaky 1");

    await history.push("/b");
    await settle();
    expect(captured.navigation?.state()).toBe("loading");
    server.last().cut();
    await settle();
    expect(captured.navigation?.state()).toBe("idle");
  });
});

describe("revalidate()", () => {
  it.each([undefined, "/b"])("retries an opened drawer after sign-in (scope: %s)", async (scope) => {
    const server = fakeServer();
    const history = createMemoryHistory(["/a"]);
    const drawer = createQueryViewHistory(history, "p");
    const container = document.createElement("div");
    const redirects: string[] = [];
    cleanup = render(() => createComponent(RouterProvider, {
      routes,
      history,
      cache: createSharedDataCache({ fetch: server.fetch }),
      onRedirect: (location) => { redirects.push(location); },
      get children() {
        captured.router = useRouter();
        return createComponent(RouterView, { name: "drawer", history: drawer });
      },
    }), container);
    await captured.router?.revalidate(scope);
    expect(server.requests).toHaveLength(0);
    await drawer.push("/b");
    await settle();
    server.last().redirect();
    await settle();
    expect(redirects).toEqual(["/login"]);
    const done = captured.router?.revalidate(scope);
    await settle();
    expect(server.requests.map((request) => request.path)).toEqual(["/b", "/b"]);
    answer(server.last(), "2");
    await done;
    await settle();
    expect(container.querySelector("h2")?.textContent).toBe("title 2");
  });

  it("keeps slower keys' values and resolves with the last loader", async () => {
    const { server, text } = await mount();
    let resolved = false;
    const done = captured.router?.revalidate().then(() => (resolved = true));
    await settle();
    expect(server.last()).toMatchObject({ path: "/a", skip: null });
    expect(text()).toBe("ada 1 | title 1 | flaky 1");

    server.last().data("flaky", "flaky 2");
    await settle();
    expect(text()).toBe("ada 1 | title 1 | flaky 2");
    expect(captured.navigation?.state()).toBe("idle");
    expect(resolved).toBe(false);

    server.last().data(VIEWER, "ada 2");
    await settle();
    expect(text()).toBe("ada 2 | title 1 | flaky 2");
    expect(resolved).toBe(false);

    server.last().data("title", "title 2");
    server.last().done();
    await done;
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
  });

  it("shows the error of a key that fails after the first answer", async () => {
    const { server, text } = await mount();
    const done = captured.router?.revalidate();
    server.last().data("title", "title 2");
    await settle();
    server.last().fail("flaky");
    server.last().data(VIEWER, "ada 2");
    server.last().done();
    await done;
    await settle();
    expect(text()).toBe("ada 2 | title 2 | error");
  });

  it("resolves when the view moves before the last loader answers", async () => {
    const { server, history } = await mount();
    const done = captured.router?.revalidate();
    server.last().data("flaky", "flaky 2");
    await settle();
    await history.push("/b");
    await done;
    expect(server.last().path).toBe("/b");
  });

  it("resolves when the view unmounts before the last loader answers", async () => {
    const { server, dispose } = await mount();
    const done = captured.router?.revalidate();
    server.last().data("flaky", "flaky 2");
    await settle();
    dispose();
    await expect(done).resolves.toBeUndefined();
  });

  it("waits for the load a retry replaced the revalidation's with", async () => {
    const { server, text } = await mount();
    let resolved = false;
    const done = captured.router?.revalidate().then(() => (resolved = true));
    server.last().data("flaky", "flaky 2");
    await settle();
    captured.flaky?.retry();
    await settle();
    expect(resolved).toBe(false);
    expect(text()).toBe("ada 1 | title 1 | flaky 2");
    for (const [key, value] of [[VIEWER, "ada 3"], ["title", "title 3"], ["flaky", "flaky 3"]] as const) server.last().data(key, value);
    server.last().done();
    await done;
    await settle();
    expect(text()).toBe("ada 3 | title 3 | flaky 3");
  });
});

describe("revalidate(path) with an escaped path", () => {
  it.each([
    ["two words", "/items/two%20words"],
    ["café", "/items/caf%C3%A9"],
    ["日本 語", "/items/%E6%97%A5%E6%9C%AC%20%E8%AA%9E"],
    ["a+b&c=d", "/items/a+b&c=d"],
  ])("takes the param %s raw or escaped", async (id, path) => {
    const { asks } = await mountItems(path, "/items/other");
    expect(captured.router?.view()?.params()).toEqual({ id });
    for (const spelling of [`/items/${id}`, path, `/items/${encodeURIComponent(id)}`]) expect(await asks(spelling)).toEqual([path]);
  });

  it("finds a drawer whose param holds the path raw", async () => {
    const { asks } = await mountItems("/items/other", "/items/two words");
    for (const spelling of ["/items/two words", "/items/two%20words"]) expect(await asks(spelling)).toEqual(["/items/two%20words"]);
  });

  it.each([
    ["my%2520org", "my%20org"],
    ["a%252Fb", "a%2Fb"],
    ["100%2525", "100%25"],
  ])("unescapes once, so %s and %s are two paths", async (twice, once) => {
    const { asks } = await mountItems(`/items/${twice}`, `/items/${once}`);
    expect(await asks(`/items/${twice}`)).toEqual([`/items/${twice}`]);
    expect(await asks(`/items/${once}`)).toEqual([`/items/${once}`]);
  });

  it("doesn't take an escaped slash, ? or # for a real one", async () => {
    const { asks } = await mountItems("/items/a%2Fb", "/items/a%3Fb%23c");
    expect(await asks("/items/a/b")).toEqual([]);
    expect(await asks("/items/a?b#c")).toEqual([]);
    expect(await asks("/items/a%2fb")).toEqual(["/items/a%2Fb"]);
    expect(await asks("/items/a%3fb%23c")).toEqual(["/items/a%3Fb%23c"]);
  });
});

describe("revalidate() during a navigation", () => {
  it.each([undefined, "/b"])("loads the new page's data again, with path %s", async (path) => {
    const { server, history, text } = await mount();
    await history.push("/b");
    await settle();
    const before = server.last();
    const done = captured.router?.revalidate(path);
    const resolved = watch(done);
    expect(server.requests).toHaveLength(3);
    // The layout's data is from before the save too.
    expect(server.last()).toMatchObject({ path: "/b", skip: null });
    answer(before, "stale");
    await settle();
    expect(text()).toBe("ada 1 | title 1 | flaky 1");
    expect(captured.navigation?.state()).toBe("loading");
    expect(resolved()).toBe(false);

    server.last().data("flaky", "flaky b2");
    await settle();
    // The layout keeps its value while the page shows each key.
    expect(text()).toContain("ada 1 | ");
    expect(text()).toContain(" | flaky b2");
    expect(captured.navigation?.state()).toBe("loading");
    expect(resolved()).toBe(false);

    answer(server.last(), "b2");
    await done;
    await settle();
    expect(text()).toBe("ada b2 | title b2 | flaky b2");
    expect(captured.navigation?.state()).toBe("idle");
    expect(server.requests).toHaveLength(3);
  });

  it("loads again once the page shows its first key", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    server.last().data("flaky", "flaky b1");
    await settle();
    const done = captured.router?.revalidate();
    await settle();
    expect(text()).toContain("flaky b1");
    expect(captured.navigation?.state()).toBe("loading");
    answer(server.last(), "b2");
    await done;
    await settle();
    expect(text()).toBe("ada b2 | title b2 | flaky b2");
    expect(captured.navigation?.state()).toBe("idle");
  });

  it("loads the page before afresh on Back, and keeps it on screen meanwhile", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    const done = captured.router?.revalidate();
    history.go(-1);
    await done;
    await settle();
    expect(server.last()).toMatchObject({ path: "/a", skip: null });
    server.last().data("title", "title 2");
    await settle();
    expect(text()).toBe("ada 1 | title 2 | flaky 1");
    answer(server.last(), "2");
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
    expect(captured.navigation?.state()).toBe("idle");
  });

  it("doesn't load the new page again for the path the view leaves", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    await settle();
    const done = captured.router?.revalidate("/a");
    const resolved = watch(done);
    await settle();
    expect(server.requests).toHaveLength(2);
    expect(resolved()).toBe(false);
    answer(server.last(), "b");
    await done;
    await settle();
    expect(text()).toBe("ada b | title b | flaky b");

    history.go(-1);
    await settle();
    expect(server.last().path).toBe("/a");
    expect(server.requests).toHaveLength(3);
  });

  it("keeps a load from before it out of the layout data of later pages", async () => {
    const { server, history } = await mount();
    void captured.router?.revalidate();
    server.last().data("title", "title 2");
    await settle();
    const before = server.last();
    // Another path's: the load on screen goes on, and answers late.
    await captured.router?.revalidate("/other");
    before.data(VIEWER, "ada stale");
    await settle();
    await history.push("/b");
    await settle();
    expect(server.last()).toMatchObject({ path: "/b", skip: null });
  });

  it("resolves when the view unmounts before the first answer", async () => {
    const { history, dispose } = await mount();
    await history.push("/b");
    const first = captured.router?.revalidate();
    const second = captured.router?.revalidate();
    dispose();
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined]);
  });
});

describe("overlapping revalidate() calls", () => {
  it("resolve together, with the last one's data on screen", async () => {
    const { server, text } = await mount();
    const calls: (Promise<void> | undefined)[] = [captured.router?.revalidate()];
    await settle();
    calls.push(captured.router?.revalidate());
    // The third overtakes a call that shows its first key already.
    server.last().data("flaky", "flaky 3");
    await settle();
    calls.push(captured.router?.revalidate());
    const resolved = calls.map(watch);
    await settle();
    expect(server.requests).toHaveLength(4);
    expect(text()).toBe("ada 1 | title 1 | flaky 3");
    server.last().data("title", "title 4");
    await settle();
    expect(resolved.map((done) => done())).toEqual([false, false, false]);
    answer(server.last(), "4");
    for (const call of calls) await call;
    await settle();
    expect(text()).toBe("ada 4 | title 4 | flaky 4");
  });

  it("leave no hold on the page, which goes stale once the view left it", async () => {
    let time = 0;
    const { server, history } = await mount("ok", () => time);
    const calls = [captured.router?.revalidate(), captured.router?.revalidate()];
    await history.push("/a#top");
    calls.push(captured.router?.revalidate());
    answer(server.last(), "2");
    for (const call of calls) await call;
    await history.push("/b");
    answer(server.last(), "b");
    await settle();
    time = 9_999;
    expect(captured.router?.cache.has("/a")).toBe(true);
    time = 10_000;
    expect(captured.router?.cache.has("/a")).toBe(false);
    expect(captured.router?.cache.has("/b")).toBe(true);
  });

  it("resolve when the view moves on", async () => {
    const { server, history } = await mount();
    const calls = [captured.router?.revalidate(), captured.router?.revalidate()];
    await settle();
    await history.push("/b");
    for (const call of calls) await call;
    expect(server.last().path).toBe("/b");
  });

  it("wait on through a navigation that only changes the hash", async () => {
    const { server, history, text } = await mount();
    const done = captured.router?.revalidate();
    const resolved = watch(done);
    await history.push("/a#top");
    await settle();
    expect(resolved()).toBe(false);
    expect(server.requests).toHaveLength(2);
    answer(server.last(), "2");
    await done;
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
  });
});

describe("revalidate() of a view the middleware stopped", () => {
  it.each([undefined, "/b"])("shows the page once access is granted, with path %s", async (path) => {
    const { server, history, text, container } = await mount();
    document.body.append(container);
    await history.push("/b");
    server.last().status(403);
    await settle();
    expect(alert()).toBe("The server answered 403.");
    const heading = container.querySelector("h1");
    expect(heading?.textContent).toBe("ada 1");

    // Still turned away.
    const again = captured.router?.revalidate(path);
    expect(server.requests).toHaveLength(3);
    server.last().status(404);
    await again;
    await settle();
    expect(alert()).toBe("The server answered 404.");

    const done = captured.router?.revalidate(path);
    server.last().data("title", "title b");
    await settle();
    expect(alert()).toBeUndefined();
    expect(text()).toBe("ada 1 | title b | pending");
    answer(server.last(), "b");
    await done;
    await settle();
    expect(text()).toBe("ada b | title b | flaky b");
    // The layout stayed mounted throughout.
    expect(container.querySelector("h1")).toBe(heading);
    container.remove();
  });

  it("lets the page behind the status go stale, and keeps its layout", async () => {
    let time = 0;
    const { server, history, text } = await mount("ok", () => time);
    await history.push("/b");
    server.last().status(403);
    await settle();
    time = 5_000;
    const done = captured.router?.revalidate("/b");
    server.last().status(403);
    await done;
    await settle();
    expect(captured.router?.cache.has("/a")).toBe(true);
    time = 10_000;
    expect(captured.router?.cache.has("/a")).toBe(false);
    expect(text()).toBe("ada 1 | - | The server answered 403.");

    history.go(-1);
    await settle();
    expect(server.last().path).toBe("/a");
    expect(server.requests).toHaveLength(4);
    answer(server.last(), "2");
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
  });

  it("recovers a page an earlier revalidation stopped", async () => {
    const { server, text, container } = await mount();
    document.body.append(container);
    const stop = captured.router?.revalidate();
    server.last().status(403);
    await stop;
    await settle();
    expect(alert()).toBe("The server answered 403.");

    const done = captured.router?.revalidate();
    answer(server.last(), "2");
    await done;
    await settle();
    expect(alert()).toBeUndefined();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
    container.remove();
  });

  it("loads the page before afresh on Back", async () => {
    const { server, history, text } = await mount();
    await history.push("/b");
    server.last().status(403);
    await settle();
    const done = captured.router?.revalidate();
    server.last().status(403);
    await done;
    history.go(-1);
    await settle();
    expect(server.last().path).toBe("/a");
    expect(server.requests).toHaveLength(4);
    answer(server.last(), "2");
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
  });
});

describe("retry() of one read", () => {
  it("keeps the page's and the layout's other values until their new ones arrive", async () => {
    const { server, text } = await mount("down");
    expect(text()).toBe("ada 1 | title 1 | error");

    captured.flaky?.retry();
    await settle();
    expect(server.requests).toHaveLength(2);
    expect(text()).toBe("ada 1 | title 1 | pending");

    server.last().data("flaky", "flaky 2");
    await settle();
    expect(text()).toBe("ada 1 | title 1 | flaky 2");

    server.last().data("title", "title 2");
    server.last().data(VIEWER, "ada 2");
    server.last().done();
    await settle();
    expect(text()).toBe("ada 2 | title 2 | flaky 2");
  });

  it("keeps the page when the retry's request breaks off", async () => {
    const { server, text } = await mount("down");
    captured.flaky?.retry();
    await settle();
    server.last().cut();
    await settle();
    expect(text()).toBe("ada 1 | title 1 | error");
    expect(captured.flaky?.error()).toMatchObject({ code: "stream_truncated" });
  });
});
