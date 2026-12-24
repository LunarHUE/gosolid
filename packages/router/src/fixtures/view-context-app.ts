// An app whose page and secondary views sit under different tenants:
// view-context.ssr.test.tsx renders it through createServerEntry into
// view-context.html, and client.view-context.test.ts hydrates that page.
// Written with createComponent, not JSX, so both builds of Solid run the
// same code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, merge, type Component } from "solid-js";
import type { DataRead } from "../index.js";
import { createMemoryHistory, createQueryViewHistory, RouterView, useRouter, useView, type ClientRoute, type RouteModule, type ViewHandle } from "../router.js";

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

// The root layout: the page, a view over ?p=, and a view whose path is
// nowhere in the URL.
function Shell(props: { readonly children?: JSX.Element }): JSX.Element {
  const parent = useRouter().history;
  if (parent === undefined) throw new Error("the entries give the router a history");
  return [
    section("page", () => props.children),
    section("drawer", () => createComponent(RouterView, { name: "drawer", history: createQueryViewHistory(parent, "p") })),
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
  route("/orgs/[id]", "/orgs/{id}", { default: Tenant }),
];
