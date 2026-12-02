// One app for the hydration round trip: router.ssr.test.tsx renders it on the
// server into hydration.html, and hydration.test.ts hydrates that HTML. It is
// written with createComponent, not JSX, so both builds of Solid run the same
// code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, merge, type Component } from "solid-js";
import { cap, defineRoute, param, type DataRead } from "../index.js";
import { createMemoryHistory, RouterProvider, RouterView, type ClientRoute, type SharedDataCache } from "../router.js";

interface MachineProps {
  readonly params: { readonly id: string };
  readonly context: { readonly auth?: { readonly viewer: string } };
  readonly data: { readonly summary: DataRead<{ readonly hostname: string }> };
}

function MachinePage(props: MachineProps): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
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
    page: {
      default: MachinePage,
      route: defineRoute({
        data: { summary: cap("machine.get", { id: param("id") }) },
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
