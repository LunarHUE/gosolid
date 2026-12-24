// @vitest-environment jsdom
// Loads whose keys finish at different times: a retry, a revalidation and a
// navigation each show a key as it arrives and end with the last one.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, Loading, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import type { DataRead } from "./index.js";
import {
  createMemoryHistory,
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
async function mount(flaky: "ok" | "down" = "ok") {
  const server = fakeServer();
  const history = createMemoryHistory(["/a"]);
  const container = document.createElement("div");
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: createSharedDataCache({ fetch: server.fetch }),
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
  return { server, history, text, dispose };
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
