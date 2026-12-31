// One app for the hydration round trip: router.ssr.test.tsx renders it on the
// server into hydration.html, and hydration.test.ts hydrates that HTML. It is
// written with createComponent, not JSX, so both builds of Solid run the same
// code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, merge, type Component } from "solid-js";
import { call, defineRoute, param, type DataRead } from "../index.js";
import { createMemoryHistory, RouterProvider, RouterView, useRouteMeta, type ClientRoute, type SharedDataCache } from "../router.js";

interface MachineProps {
  readonly params: { readonly id: string };
  readonly context: { readonly auth?: { readonly viewer: string } };
  readonly data: { readonly summary: DataRead<{ readonly hostname: string }> };
}

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;

// A layout that titles its frame from the page's meta.
function Frame(props: { readonly children: JSX.Element }): JSX.Element {
  const meta = useRouteMeta();
  return [
    createComponent(
      Tag,
      merge(
        { component: "h2", class: "frame" },
        {
          get children() {
            return meta().frame?.title ?? "untitled";
          },
        },
      ),
    ),
    props.children,
  ];
}

function MachinePage(props: MachineProps): JSX.Element {
  return createComponent(
    Tag,
    merge(
      { component: "p", class: "machine" },
      {
        get children() {
          return `${props.context.auth?.viewer ?? "nobody"}|${props.params.id}|${props.data.summary.data()?.hostname ?? "loading"}`;
        },
      },
    ),
  );
}

export const routes: readonly ClientRoute[] = [
  {
    id: "/machines/[id]",
    path: "/machines/{id}",
    layouts: [{ default: Frame, route: defineRoute({ meta: { frame: { title: "Fleet" } } }) }],
    layoutIds: ["src/routes/layout.tsx"],
    page: {
      default: MachinePage,
      route: defineRoute({
        meta: { frame: { title: "Machine" } },
        data: { summary: call("machine.get", { id: param("id") }) },
        head: ({ data }) => ({ title: data.summary.data()?.hostname ?? "Machine" }),
      }),
    },
  },
];

export function HydrationApp(props: {
  readonly cache: SharedDataCache;
  readonly path: string;
  readonly context?: { readonly [name: string]: unknown };
}): JSX.Element {
  return createComponent(RouterProvider, {
    routes,
    cache: props.cache,
    context: props.context,
    get children() {
      return createComponent(RouterView, { history: createMemoryHistory([props.path]) });
    },
  });
}
