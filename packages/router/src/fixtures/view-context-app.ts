// An app whose page and secondary views sit under different tenants:
// view-context.ssr.test.tsx renders it through createServerEntry into
// view-context.html, and client.view-context.test.ts hydrates that page.
// Written with createComponent, not JSX, so both builds of Solid run the
// same code and allocate the same hydration ids.
import { Dynamic, isServer, type JSX } from "@solidjs/web";
import { createComponent, createSignal, merge, Show, untrack, type Component } from "solid-js";
import type { DataRead } from "../index.js";
import { createMemoryHistory, createQueryViewHistory, RouterView, useRouter, useView, type ClientRoute, type RouteModule, type Router, type ViewHandle } from "../router.js";

// Show's overloads leave createComponent on the callback form.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const When = Show as unknown as Component<{ readonly when: boolean; readonly children: JSX.Element }>;

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, props: Record<string, unknown>): JSX.Element => createComponent(Tag, merge({ component }, props));

const section = (id: string, children: () => JSX.Element): JSX.Element =>
  tag("section", {
    id,
    get children() {
      return children();
    },
  });

/** The router, and the contexts the drawer's fallback or status read as it rendered. */
export const outside: { router?: Router; read?: readonly unknown[] } = {};

// `view()` too on the server, where a test can't call it from outside. In the
// browser, a component that calls it while views register is made again.
function peek(): void {
  const own = useView()?.context();
  outside.read = isServer ? [own, useRouter().view("drawer")?.context()] : [own];
}

function Waiting(): JSX.Element {
  untrack(peek);
  return tag("i", { children: "waiting" });
}

function Denied(props: { readonly status: number }): JSX.Element {
  untrack(peek);
  return tag("p", {
    get children() {
      return `denied ${props.status}`;
    },
  });
}

/** Mounts a third view beside the page, at `path`. */
export const late: { open?: (path: string) => void } = {};

// The root layout: the page, a view over ?p=, a view whose path is nowhere
// in the URL, and one the app mounts later.
function Shell(props: { readonly children?: JSX.Element }): JSX.Element {
  const router = useRouter();
  outside.router = router;
  const parent = router.history;
  if (parent === undefined) throw new Error("the entries give the router a history");
  const [path, setPath] = createSignal("");
  late.open = (to) => void setPath(to);
  return [
    section("page", () => props.children),
    section("drawer", () =>
      createComponent(RouterView, {
        name: "drawer",
        history: createQueryViewHistory(parent, "p"),
        get fallback() {
          return createComponent(Waiting, {});
        },
        status: Denied,
      }),
    ),
    section("late", () =>
      createComponent(When, {
        get when() {
          return path() !== "";
        },
        get children() {
          return createComponent(RouterView, { name: "late", history: createMemoryHistory([path()]), fallback: "waiting" });
        },
      }),
    ),
    section("side", () => createComponent(RouterView, { name: "side", history: createMemoryHistory(["/plain"]) })),
  ];
}

/** The views that rendered a page, by name. */
export const handles: { [name: string]: ViewHandle } = {};

function record(): void {
  const view = useView();
  if (view !== null) handles[view.name] = view;
}

interface TenantProps {
  readonly params: { readonly [name: string]: string };
  readonly context: { readonly tenant: { readonly name: string } };
}

// Reads the tenant unguarded, as a page under a tenant middleware may.
function Tenant(props: TenantProps): JSX.Element {
  record();
  return tag("p", {
    get children() {
      return `${props.params["id"]} ${props.context.tenant.name}`;
    },
  });
}

// Shows all of its context, which its route's middleware leaves empty.
function Plain(props: { readonly context: object }): JSX.Element {
  record();
  return tag("p", {
    get children() {
      return `plain ${Object.keys(props.context).join()}`;
    },
  });
}

interface ItemProps {
  readonly params: { readonly [name: string]: string };
  readonly context: { readonly tenant?: { readonly name: string } };
  readonly data: { readonly item: DataRead<{ readonly name: string }> };
}

// Shows its param, tenant and data, or a dash for the last two.
function Item(props: ItemProps): JSX.Element {
  record();
  return tag("p", {
    get children() {
      return `${props.params["id"]}|${props.context.tenant?.name ?? "-"}|${props.data.item.data()?.name ?? "-"}`;
    },
  });
}

// A layout and page that both read the tenant unguarded. The layout has data
// that routes under it share.
const strictLayout: RouteModule = {
  default: (props: TenantProps & { readonly children?: JSX.Element }) => [
    tag("h2", {
      get children() {
        return props.context.tenant.name;
      },
    }),
    props.children,
  ],
  route: { data: { site: { capability: "site.get", input: {} } } },
};

const errorView: RouteModule = {
  default: (props: { readonly error: Error; readonly reset: () => void }) => [
    tag("p", {
      get children() {
        return `failed: ${props.error.message}`;
      },
    }),
    tag("button", { type: "button", onClick: () => props.reset(), children: "Retry" }),
  ],
};

const route = (id: string, path: string, page: RouteModule): ClientRoute => ({
  id,
  path,
  rootLayout: true,
  layouts: [{ default: Shell }],
  layoutIds: ["src/routes/layout.tsx"],
  page,
});

export const routes: readonly ClientRoute[] = [
  route("/", "/{$}", { default: Plain }),
  route("/plain", "/plain", { default: Plain }),
  route("/teams/[id]", "/teams/{id}", { default: Tenant }),
  route("/items/[id]", "/items/{id}", { default: Item, route: { data: { item: { capability: "item.get", input: { id: { $param: "id" } } } } } }),
  route("/metered/[id]", "/metered/{id}", { default: Item, route: { meta: { frame: { title: "Metered" } }, data: { item: { capability: "item.get", input: { id: { $param: "id" } } } } } }),
  route("/orgs/[id]", "/orgs/{id}", { default: Tenant }),
  {
    ...route("/strict/[id]", "/strict/{id}", { default: Tenant }),
    layouts: [{ default: Shell }, strictLayout],
    layoutIds: ["src/routes/layout.tsx", "src/routes/strict/layout.tsx"],
    errors: [errorView],
    errorLevels: [0],
  },
];
