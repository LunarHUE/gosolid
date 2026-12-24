// An app whose not-found page has middleware of its own, flags, and reads its
// value unguarded: not-found-context.ssr.test.tsx renders it through
// createServerEntry into not-found-context*.html, and
// client.not-found-context.test.ts hydrates those pages and navigates.
// Written with createComponent, not JSX, so both builds of Solid run the same
// code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, Loading, merge, type Component } from "solid-js";
import { optional, type DataRead } from "../index.js";
import { createQueryViewHistory, RouterView, useRouter, type ClientRoute, type RouteModule } from "../router.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, props: Record<string, unknown>, children: () => unknown): JSX.Element =>
  createComponent(
    Tag,
    merge(
      { component, ...props },
      {
        get children() {
          return children();
        },
      },
    ),
  );

interface Tenant {
  readonly tenant?: { readonly name: string };
}

type Read = DataRead<{ readonly name: string }>;

function Shell(props: { readonly children?: JSX.Element }): JSX.Element {
  const parent = useRouter().history;
  if (parent === undefined) throw new Error("the entries give the router a history");
  return [
    tag("section", { id: "page" }, () => props.children),
    tag("section", { id: "drawer" }, () => createComponent(RouterView, { name: "drawer", history: createQueryViewHistory(parent, "p") })),
  ];
}

// The tenant stays the page's own while the not-found page is in its place.
const OrgLayout = (props: { readonly context: Tenant; readonly children?: JSX.Element }): JSX.Element => [
  tag("h1", {}, () => props.context.tenant?.name ?? "no tenant"),
  props.children,
];

const Item = (props: { readonly context: Tenant; readonly data: { readonly item: Read; readonly extra: Read } }): JSX.Element =>
  tag("p", {}, () => `${props.data.item.data()?.name ?? "-"}|${props.data.extra.error()?.message ?? "extra"}`);

const Late = (props: { readonly data: { readonly item: Read } }): JSX.Element =>
  createComponent(Loading, {
    fallback: "loading",
    get children() {
      return tag("p", {}, () => props.data.item.data()?.name ?? "-");
    },
  });

interface NotFoundProps {
  readonly params: { readonly [name: string]: string };
  readonly context: { readonly flags: { readonly beta: boolean; readonly id: string } };
}

const NotFound = (props: NotFoundProps): JSX.Element =>
  tag("p", { class: "missing" }, () => `404 ${props.context.flags.id} beta=${String(props.context.flags.beta)}`);

const item = { capability: "item.get", input: { id: { $param: "id" } } };
const root: RouteModule = { default: Shell };

const route = (id: string, path: string, page: RouteModule, ...layouts: RouteModule[]): ClientRoute => ({
  id,
  path,
  rootLayout: true,
  layouts: [root, ...layouts],
  page,
});

export const routes: readonly ClientRoute[] = [
  route("/", "/{$}", { default: () => tag("p", {}, () => "home") }),
  route("/items/[id]", "/items/{id}", { default: Item, route: { data: { item, extra: optional(item) } } }),
  route("/orgs/[id]", "/orgs/{id}", { default: Item, route: { data: { item, extra: optional(item) } } }, { default: OrgLayout, route: { meta: { tenant: {} } } }),
  route("/late/[id]", "/late/{id}", { default: Late, route: { data: { item } } }),
  route("not-found", "/_not-found", {
    default: NotFound,
    route: { meta: { flags: {} }, head: ({ context }: NotFoundProps) => ({ title: `404 beta=${String(context.flags.beta)}` }) },
  }),
];
