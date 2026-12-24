// An app whose not-found page has middleware of its own, flags, and reads its
// value unguarded: not-found-context.ssr.test.tsx renders it through
// createServerEntry into not-found-context*.html, and
// client.not-found-context.test.ts hydrates those pages and navigates.
// Written with createComponent, not JSX, so both builds of Solid run the same
// code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, createSignal, Loading, merge, type Component } from "solid-js";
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

// Reads its own key unguarded in a <Loading> around the page, inside a layout
// that needs nothing.
const HeldLayout = (props: { readonly data: { readonly item: Read }; readonly children?: JSX.Element }): JSX.Element =>
  createComponent(Loading, {
    fallback: "loading",
    get children() {
      // Unguarded on purpose, as a page may read it.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return [tag("h2", {}, () => (props.data.item.data() as { readonly name: string }).name), props.children];
    },
  });

// Reads a key a `subscribe` hook can take over.
const LiveLayout = (props: { readonly data: { readonly live: Read }; readonly children?: JSX.Element }): JSX.Element =>
  createComponent(Loading, {
    fallback: "loading",
    get children() {
      return [tag("h1", {}, () => `${props.data.live.data()?.name ?? "-"} ${props.data.live.status()}`), props.children];
    },
  });

/** Makes the page of /late-reset throw, beside a read that is still waiting. */
export const [crashed, setCrashed] = createSignal(false);

const Crashing = (props: { readonly data: { readonly item: Read } }): JSX.Element => [
  tag("p", {}, () => {
    if (crashed()) throw new Error("crashed");
    return "fine";
  }),
  createComponent(Late, props),
];

const Reset = (props: { readonly error: unknown; readonly reset: () => void }): JSX.Element =>
  tag("button", { onClick: () => props.reset() }, () => (props.error instanceof Error ? props.error.message : "no error"));

interface NotFoundProps {
  readonly params: { readonly [name: string]: string };
  readonly context: { readonly flags: { readonly beta: boolean; readonly id: string } };
}

const NotFound = (props: NotFoundProps): JSX.Element =>
  tag("p", { class: "missing" }, () => `404 ${props.context.flags.id} beta=${String(props.context.flags.beta)}`);

const item = { capability: "item.get", input: { id: { $param: "id" } } };
const live = { capability: "live.get", input: { id: { $param: "id" } } };
const liveLayout: RouteModule = { default: LiveLayout, route: { data: { live } } };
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
  route(
    "/late-org/[id]",
    "/late-org/{id}",
    { default: () => tag("p", {}, () => "page") },
    { default: (props: { readonly children?: JSX.Element }) => [tag("h1", {}, () => "outer"), props.children] },
    { default: HeldLayout, route: { data: { item } } },
  ),
  route("/late-live/[id]", "/late-live/{id}", { default: Late, route: { data: { item } } }, liveLayout),
  route("/late-live-org/[id]", "/late-live-org/{id}", { default: () => tag("p", {}, () => "page") }, { default: (props: { readonly children?: JSX.Element }) => [tag("h2", {}, () => "outer"), props.children] }, liveLayout),
  { ...route("/late-reset/[id]", "/late-reset/{id}", { default: Crashing, route: { data: { item } } }), errors: [{ default: Reset }] },
  route("not-found", "/_not-found", {
    default: NotFound,
    route: { meta: { flags: {} }, head: ({ context }: NotFoundProps) => ({ title: `404 beta=${String(context.flags.beta)}` }) },
  }),
];
