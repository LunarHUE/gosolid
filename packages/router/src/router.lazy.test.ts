// @vitest-environment jsdom
// Navigations to routes whose chunks are still loading: the middleware or a
// loader can stop them after the first data, and layouts already in hand
// keep their data.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataRead } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  preloadRoute,
  RouterProvider,
  RouterView,
  useRouter,
  type ClientRoute,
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
  /** Sends a last frame and ends the response. */
  end(frame: { readonly type: "done" } | { readonly type: "redirect"; readonly location: string } | { readonly type: "status"; readonly status: number }): void;
}

function fakeServer() {
  const requests: Request[] = [];
  const fetch = (url: string): Promise<Response> => {
    const params = new URL(url, "http://x").searchParams;
    let open = true;
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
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
    send({ type: "match", buildId: "dev", route: "/", params: {} });
    requests.push({
      path: params.get("path") ?? "",
      skip: params.get("skip"),
      data: (key, data) => send({ type: "data", key, ok: true, data }),
      end: (frame) => {
        send(frame);
        if (open) controller?.close();
        open = false;
      },
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "application/x-ndjson" } }));
  };
  const last = (): Request => {
    const found = requests.at(-1);
    if (found === undefined) throw new Error("no request yet");
    return found;
  };
  return { fetch, requests, last };
}

/** A route chunk that arrives when the test says. */
function chunk(module: RouteModule) {
  const box: { resolve?: (module: RouteModule) => void } = {};
  const promise = new Promise<RouteModule>((resolve) => {
    box.resolve = resolve;
  });
  return { source: vi.fn<() => Promise<RouteModule>>(() => promise), arrive: () => box.resolve?.(module) };
}

type UntypedPreload = (route: string, options: { readonly params: { readonly org: string } }) => Promise<void>;

const show = (read: DataRead<string>): string => read.data() ?? read.status();

const orgLayout: RouteModule = {
  default: (props: { readonly data: { readonly org: DataRead<string> }; readonly children?: JSX.Element }) => [
    el("h1", { get children() { return show(props.data.org); } }),
    props.children,
  ],
  route: { data: { org: { capability: "org.get", input: {} } } },
};

const teamLayout: RouteModule = {
  default: (props: { readonly data: { readonly team: DataRead<string> }; readonly children?: JSX.Element }) => [
    el("h2", { get children() { return show(props.data.team); } }),
    props.children,
  ],
  route: { data: { team: { capability: "team.get", input: {} } } },
};

const page: RouteModule = {
  default: (props: { readonly data: { readonly title: DataRead<string>; readonly slow: DataRead<string> } }) =>
    el("p", { get children() { return `${show(props.data.title)}, ${show(props.data.slow)}`; } }),
  route: { data: { title: { capability: "title.get", input: {} }, slow: { capability: "slow.get", input: {} } } },
};

const ORG = "$layout[0].org";

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

let cleanup: (() => void) | undefined;

/** Mounts `path`. With `hydrated`, the chunks of that route are in, as `hydrateApp` loads them. */
async function mount(path: string, hydrated?: string) {
  const server = fakeServer();
  const layout = chunk(orgLayout);
  const inner = chunk(teamLayout);
  const [first, second, nested] = [chunk(page), chunk(page), chunk(page)];
  const shared = { layouts: [layout.source], layoutIds: ["src/routes/orgs/[org]/layout.tsx"] };
  const table: readonly ClientRoute[] = [
    { id: "/", path: "/{$}", page: { default: () => el("p", { children: "home" }) } },
    { id: "/orgs/[org]/first", path: "/orgs/{org}/first", ...shared, page: first.source },
    { id: "/orgs/[org]/second", path: "/orgs/{org}/second", ...shared, page: second.source },
    {
      id: "/orgs/[org]/nested",
      path: "/orgs/{org}/nested",
      layouts: [layout.source, inner.source],
      layoutIds: [...shared.layoutIds, "src/routes/orgs/[org]/nested/layout.tsx"],
      page: nested.source,
    },
  ];
  if (hydrated !== undefined) for (const { arrive } of [layout, first]) arrive();
  const routes = hydrated === undefined ? table : await preloadRoute(table, hydrated);
  const history = createMemoryHistory([path]);
  const container = document.createElement("div");
  const onStatus = vi.fn<(status: number, path: string) => void>();
  const captured: { router?: Router } = {};
  const Probe = (): JSX.Element => {
    captured.router = useRouter();
    return null;
  };
  cleanup = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: createSharedDataCache({ fetch: server.fetch }),
        history,
        onStatus,
        get children() {
          return [createComponent(Probe, {}), createComponent(RouterView, {})];
        },
      }),
    container,
  );
  await settle();
  const text = (selector: string): string | undefined => container.querySelector(selector)?.textContent;
  return {
    server,
    history,
    layout,
    first,
    second,
    inner,
    nested,
    onStatus,
    router: () => captured.router,
    // The test's routes aren't in the RouteRegistry its types come from.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    preload: (route: string, org: string) => (captured.router?.preload as unknown as UntypedPreload | undefined)?.(route, { params: { org } }),
    go: async (to: string) => {
      await history.push(to);
      await settle();
    },
    at: () => captured.router?.view()?.location().pathname,
    heading: () => text("h1"),
    team: () => text("h2"),
    page: () => text("p"),
    status: () => text("[role=alert]"),
  };
}

/** Mounts `/`, whose only request is answered. */
async function mountHome() {
  const app = await mount("/");
  app.server.last().end({ type: "done" });
  await settle();
  return app;
}

/** Mounts `/orgs/a/first` with its chunks and data in. `second`'s page chunk isn't. */
async function mountOrg() {
  const app = await mount("/orgs/a/first", "/orgs/[org]/first");
  answer(app.server.last(), "a");
  await settle();
  expect([app.heading(), app.page()]).toEqual(["org a", "title a, slow a"]);
  return app;
}

function answer(request: Request, name: string): void {
  if (request.skip === null) request.data(ORG, `org ${name}`);
  request.data("title", `title ${name}`);
  request.data("slow", `slow ${name}`);
  request.end({ type: "done" });
}

afterEach(() => {
  cleanup?.();
  cleanup = undefined;
});

describe("a load stopped after its first data, while chunks load", () => {
  it("follows the redirect and never shows the page", async () => {
    const app = await mountHome();
    await app.go("/orgs/alias/first");
    app.server.last().data(ORG, "org alias");
    await settle();
    app.server.last().end({ type: "redirect", location: "/" });
    await settle();
    app.layout.arrive();
    app.first.arrive();
    await settle();
    expect(app.history.location().pathname).toBe("/");
    expect(app.at()).toBe("/");
    expect(app.page()).toBe("home");
  });

  it("follows the redirect of a preload that already had data", async () => {
    const app = await mountHome();
    const preloaded = app.preload("/orgs/[org]/first", "alias");
    await settle();
    app.server.last().data(ORG, "org alias");
    await settle();
    await app.go("/orgs/alias/first");
    expect(app.server.requests).toHaveLength(2);
    app.server.last().end({ type: "redirect", location: "/" });
    await settle();
    app.layout.arrive();
    app.first.arrive();
    await preloaded;
    await settle();
    expect(app.at()).toBe("/");
    expect(app.page()).toBe("home");
  });

  it("shows a status in place of the page", async () => {
    const app = await mountHome();
    await app.go("/orgs/a/first");
    app.server.last().data(ORG, "org a");
    await settle();
    app.server.last().end({ type: "status", status: 403 });
    await settle();
    app.layout.arrive();
    app.first.arrive();
    await settle();
    expect(app.at()).toBe("/orgs/a/first");
    expect(app.status()).toBe("The server answered 403.");
    expect(app.heading()).toBeUndefined();
    expect(app.onStatus.mock.calls).toEqual([[403, "/orgs/a/first"]]);
  });

  it("ignores the redirect of a navigation that a newer one replaced", async () => {
    const app = await mountHome();
    await app.go("/orgs/a/first");
    const old = app.server.last();
    old.data(ORG, "org a");
    await settle();
    await app.go("/orgs/b/second");
    old.end({ type: "redirect", location: "/" });
    answer(app.server.last(), "b");
    await settle();
    app.layout.arrive();
    app.second.arrive();
    app.first.arrive();
    await settle();
    expect(app.at()).toBe("/orgs/b/second");
    expect([app.heading(), app.page()]).toEqual(["org b", "title b, slow b"]);
  });
});

describe("the data of a shared layout, while the next page's chunk loads", () => {
  it("stays on screen and isn't loaded again", async () => {
    const app = await mountOrg();
    await app.go("/orgs/a/second");
    // The request doesn't wait for the chunk.
    expect(app.second.source).toHaveBeenCalledTimes(1);
    expect(app.server.last()).toMatchObject({ path: "/orgs/a/second", skip: "0" });
    app.server.last().data("title", "title 2");
    await settle();
    app.second.arrive();
    await settle();
    // The page shows from its first answer, inside the layout as it was.
    expect([app.heading(), app.page()]).toEqual(["org a", "title 2, pending"]);
  });

  it("isn't loaded again by a preload", async () => {
    const app = await mountOrg();
    const preloaded = app.preload("/orgs/[org]/second", "a");
    await settle();
    expect(app.server.last()).toMatchObject({ path: "/orgs/a/second", skip: "0" });
    answer(app.server.last(), "2");
    app.second.arrive();
    await preloaded;
    await app.go("/orgs/a/second");
    expect(app.server.requests).toHaveLength(2);
    expect([app.heading(), app.page()]).toEqual(["org a", "title 2, slow 2"]);
  });

  it("isn't loaded again while a layout inside it is still loading", async () => {
    const app = await mountOrg();
    await app.go("/orgs/a/nested");
    expect(app.server.last()).toMatchObject({ path: "/orgs/a/nested", skip: "0" });
    app.server.last().data("$layout[1].team", "team a");
    await settle();
    app.inner.arrive();
    app.nested.arrive();
    await settle();
    expect([app.heading(), app.team(), app.page()]).toEqual(["org a", "team a", "pending, pending"]);
  });

  it("is loaded for another tenant", async () => {
    const app = await mountOrg();
    await app.go("/orgs/b/second");
    expect(app.server.last()).toMatchObject({ path: "/orgs/b/second", skip: null });
    app.server.last().data("title", "title b");
    await settle();
    app.second.arrive();
    await settle();
    expect(app.heading()).toBe("pending");
    app.server.last().data(ORG, "org b");
    await settle();
    expect(app.heading()).toBe("org b");
  });

  it("does not reuse a late layout response after revalidating with the page chunk pending", async () => {
    const app = await mountOrg();
    await app.go("/orgs/b/second");
    const original = app.server.last();
    void app.router()?.revalidate();
    await settle();
    answer(original, "old");
    app.second.arrive();
    await settle();
    await app.go("/orgs/b/nested");
    expect(app.server.last()).toMatchObject({ path: "/orgs/b/nested", skip: null });
  });

  it("is loaded again after a revalidation that ran before the layout's chunk came in", async () => {
    const app = await mountHome();
    await app.go("/orgs/a/first");
    answer(app.server.last(), "old");
    await settle();
    void app.router()?.revalidate();
    await settle();
    app.layout.arrive();
    app.first.arrive();
    await settle();
    await app.go("/orgs/a/second");
    expect(app.server.last()).toMatchObject({ path: "/orgs/a/second", skip: null });
  });
});
