// @vitest-environment jsdom
// Middleware context from /_data, per view.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { createMemoryHistory, type RouterHistory } from "./index.js";
import { createSharedDataCache, RouterProvider, RouterView, useView, type ClientRoute, type SharedDataCache, type ViewHandle } from "./router.js";

type Context = { readonly [name: string]: unknown };

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

function ndjson(lines: readonly unknown[]): Response {
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });
}

const viewer = (context: Context): string => {
  const auth = context["auth"];
  if (typeof auth !== "object" || auth === null || !("viewer" in auth)) return "-";
  return typeof auth.viewer === "string" ? auth.viewer : "nobody";
};

const handles: { [view: string]: ViewHandle } = {};

const show = (name: string) => ({
  default: (props: { readonly context: Context; readonly children?: JSX.Element }) => {
    const handle = useView();
    if (handle !== null) handles[handle.name] = handle;
    return [
    el("output", {
      class: name,
      get children() {
        return JSON.stringify(props.context);
      },
    }),
    props.children,
    ];
  },
});

const rootLayout = {
  default: (props: { readonly context: Context; readonly children?: JSX.Element }) => [
    el("header", {
      get children() {
        return viewer(props.context);
      },
    }),
    props.children,
  ],
};

const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", layouts: [rootLayout], page: show("page") },
  { id: "/machines", path: "/machines", layouts: [rootLayout, show("authed")], page: show("page") },
  { id: "/org/[orgId]", path: "/org/{orgId}", layouts: [rootLayout], page: show("page") },
  { id: "/plain", path: "/plain", layouts: [], page: show("page") },
];

/** What the Go middleware would give each path. Paths not listed send no context frame. */
const contexts: { readonly [path: string]: Context } = {
  "/": { auth: { viewer: null } },
  "/machines": { auth: { viewer: "ada" }, role: { admin: true } },
  "/org/acme": { auth: { viewer: "ada" }, org: "acme" },
  "/org/globex": { auth: { viewer: "ada" }, org: "globex" },
};

function contextFetch() {
  return vi.fn<(url: string) => Promise<Response>>(async (url) => {
    const path = new URL(url, "http://x").searchParams.get("path") ?? "";
    const context = contexts[path];
    return ndjson([
      { type: "match", buildId: "dev", route: path, params: {} },
      ...(context === undefined ? [] : [{ type: "context", context }]),
      { type: "done" },
    ]);
  });
}

function mount(views: { readonly [name: string]: RouterHistory }, cache: SharedDataCache, context?: Context) {
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache,
        context,
        get children() {
          return Object.entries(views).map(([name, history]) =>
            el("section", {
              id: name,
              get children() {
                return createComponent(RouterView, { name, history });
              },
            }),
          );
        },
      }),
    container,
  );
  const text = (selector: string): string => container.querySelector(selector)?.textContent ?? "";
  return {
    text,
    page: (view = "page"): string => text(`#${view} output.page`),
    header: (view = "page"): string => text(`#${view} header`),
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

describe("middleware context over /_data", () => {
  it("keeps the server's context for the rendered path and moves on with each navigation", async () => {
    const cache = createSharedDataCache({ fetch: contextFetch() });
    // As hydration does: the cold-loaded path comes with its data, so no /_data request.
    cache.seed("/", {});
    const page = createMemoryHistory(["/"]);
    const view = mount({ page }, cache, { auth: { viewer: "ssr" } });
    await settle();
    expect(view.header()).toBe("ssr");
    expect(view.page()).toBe('{"auth":{"viewer":"ssr"}}');

    // (public) -> (authed): the layouts and the page all get the new context.
    await page.push("/machines");
    await settle();
    const authed = '{"auth":{"viewer":"ada"},"role":{"admin":true}}';
    expect(view.header()).toBe("ada");
    expect(view.text("#page output.authed")).toBe(authed);
    expect(view.page()).toBe(authed);

    await page.push("/org/acme");
    await settle();
    expect(view.page()).toBe('{"auth":{"viewer":"ada"},"org":"acme"}');

    await page.push("/org/globex");
    await settle();
    expect(view.page()).toBe('{"auth":{"viewer":"ada"},"org":"globex"}');
    expect(handles["page"]?.context()).toEqual(contexts["/org/globex"]);

    // A route whose middleware gave nothing gets an empty context, not the last one.
    await page.push("/plain");
    await settle();
    expect(view.page()).toBe("{}");

    // Back on the cold-loaded path, its cached entry still falls back to the server's.
    await page.push("/");
    await settle();
    expect(view.header()).toBe("ssr");
    view.dispose();
  });

  it("gives each view the context of its own path", async () => {
    const cache = createSharedDataCache({ fetch: contextFetch() });
    const page = createMemoryHistory(["/org/acme"]);
    const peek = createMemoryHistory(["/org/globex"]);
    const view = mount({ page, peek }, cache, { auth: { viewer: "ssr" } });
    await settle();
    expect(view.page("page")).toBe('{"auth":{"viewer":"ada"},"org":"acme"}');
    expect(view.page("peek")).toBe('{"auth":{"viewer":"ada"},"org":"globex"}');

    await peek.push("/");
    await settle();
    expect(view.header("peek")).toBe("nobody");
    expect(view.header("page")).toBe("ada");
    expect(view.page("page")).toBe('{"auth":{"viewer":"ada"},"org":"acme"}');
    view.dispose();
  });
});
