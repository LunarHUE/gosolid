// An app with secondary views for the cold load round trip:
// query-view.ssr.test.tsx renders it through createServerEntry into
// query-view.html, and client.query-view.test.ts hydrates that page with
// lazy route modules. Written with createComponent, not JSX, so both builds
// of Solid run the same code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, createSignal, merge, type Component } from "solid-js";
import type { DataRead } from "../index.js";
import { createMemoryHistory, createQueryViewHistory, RouterView, useLocation, useRouter, type ClientRoute, type RouteModule } from "../router.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, props: Record<string, unknown>): JSX.Element => createComponent(Tag, merge({ component }, props));

// The root layout: the page, a view over ?p=, and a view whose path is
// nowhere in the URL.
function Shell(props: { readonly children?: JSX.Element }): JSX.Element {
  const parent = useRouter().history;
  if (parent === undefined) throw new Error("the entries give the router a history");
  return [
    tag("main", {
      get children() {
        return props.children;
      },
    }),
    tag("aside", {
      get children() {
        return [
          createComponent(RouterView, { name: "peek", history: createQueryViewHistory(parent, "p") }),
          createComponent(RouterView, { name: "side", history: createMemoryHistory(["/side"]) }),
        ];
      },
    }),
  ];
}

// Counts clicks next to the name it loads, has an input to draft in, and
// shows its history state.
function Detail(props: { readonly data: { readonly item: DataRead<{ readonly name: string }> } }): JSX.Element {
  const [count, setCount] = createSignal(0);
  const location = useLocation();
  return tag("section", {
    get children() {
      return [
        tag("input", { id: "name" }),
        tag("p", {
          id: "state",
          get children() {
            return JSON.stringify(location().state ?? null);
          },
        }),
        tag("button", {
          id: "count",
          onClick: () => setCount((n) => n + 1),
          get children() {
            return `${props.data.item.data()?.name ?? "loading"} ${count()}`;
          },
        }),
      ];
    },
  });
}

const paragraph = (name: string): RouteModule => ({ default: () => tag("p", { class: name, children: name }) });

const route = (id: string, page: RouteModule): ClientRoute => ({
  id,
  path: id === "/" ? "/{$}" : id,
  rootLayout: true,
  layouts: [{ default: Shell }],
  layoutIds: ["src/routes/layout.tsx"],
  page,
});

export const routes: readonly ClientRoute[] = [
  route("/", paragraph("home")),
  route("/detail", { default: Detail, route: { data: { item: { capability: "item.get", input: { id: "i1" } } } } }),
  route("/side", paragraph("side")),
  route("/other", paragraph("other")),
];
