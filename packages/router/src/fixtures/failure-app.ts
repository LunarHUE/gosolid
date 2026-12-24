// An app whose loaders can fail, for the cold load round trip:
// failure.ssr.test.tsx renders it through createServerEntry into
// failure-*.html, and failure.test.ts hydrates those pages and navigates.
// Written with createComponent, not JSX, so both builds of Solid run the same
// code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, Loading, merge, type Component } from "solid-js";
import { cap, defineRoute, optional, param, type DataRead } from "../index.js";
import { createMemoryHistory, RouterView, type ClientRoute, type RouteErrorProps, type RouteModule } from "../router.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, name: string, children: () => unknown): JSX.Element =>
  createComponent(
    Tag,
    merge(
      { component, class: name },
      {
        get children() {
          return children();
        },
      },
    ),
  );

type Read = DataRead<{ readonly hostname: string }>;
interface LayoutProps {
  readonly data: { readonly site: Read };
  readonly children?: JSX.Element;
}

const text = (read: Read): string => read.data()?.hostname ?? read.status();

const root: RouteModule = {
  default: (props: LayoutProps) => [
    tag("header", "site", () => text(props.data.site)),
    tag("main", "main", () => props.children),
    tag("aside", "aside", () => createComponent(RouterView, { name: "side", history: createMemoryHistory(["/side"]) })),
  ],
  route: defineRoute({ data: { site: cap("machine.get", { id: "site" }) } }),
};

const items: RouteModule = {
  default: (props: { readonly data: { readonly nav: Read }; readonly children?: JSX.Element }) => [tag("nav", "nav", () => text(props.data.nav)), props.children],
  route: defineRoute({ data: { nav: cap("machine.get", { id: "nav" }) } }),
};

const item: RouteModule = {
  default: (props: { readonly data: { readonly item: Read; readonly extra: Read; readonly slow: Read } }) =>
    tag("article", "item", () => [
      tag("h1", "name", () => text(props.data.item)),
      tag("p", "extra", () => (props.data.extra.error() === undefined ? text(props.data.extra) : `failed: ${props.data.extra.error()?.message ?? ""}`)),
      createComponent(Loading, {
        get fallback() {
          return tag("p", "slow-pending", () => "loading");
        },
        get children() {
          return tag("p", "slow", () => props.data.slow.data()?.hostname ?? "no value");
        },
      }),
    ]),
  route: defineRoute({
    data: {
      item: cap("machine.get", { id: param("id") }),
      extra: optional(cap("machine.get", { id: param("id") })),
      slow: cap("machine.get", { id: param("id") }),
    },
    head: { title: "Item" },
  }),
};

const errorView = (name: string, broken: string): RouteModule => ({
  default: (props: RouteErrorProps) => {
    if (props.params["id"] === broken || props.params["id"] === "all-broken") throw new Error(`${name} broke`);
    return createComponent(
      Tag,
      merge(
        { component: "button", class: name, onClick: () => props.reset() },
        {
          get children() {
            return props.error instanceof Error ? props.error.message : "no error";
          },
        },
      ),
    );
  },
});

const missing: RouteModule = {
  default: (props: { readonly data: { readonly popular: () => string } }) => tag("p", "missing", () => `Nothing here. Try ${props.data.popular()}.`),
  route: defineRoute({ data: { popular: cap("machine.get", { id: "popular" }, (read) => () => text(read)) }, head: { title: "Not found" } }),
};

const side: RouteModule = {
  default: (props: { readonly data: { readonly side: Read } }) => tag("p", "side", () => text(props.data.side)),
  route: defineRoute({ data: { side: cap("machine.get", { id: "side" }) } }),
};

export const routes: readonly ClientRoute[] = [
  { id: "/", path: "/", rootLayout: true, layouts: [root], page: { default: () => tag("p", "home", () => "home") } },
  {
    id: "/items/[id]",
    path: "/items/{id}",
    rootLayout: true,
    layouts: [root, items],
    layoutIds: ["src/routes/layout.tsx", "src/routes/items/layout.tsx"],
    errors: [errorView("root-error", "none"), errorView("item-error", "broken")],
    errorLevels: [1, 2],
    page: item,
  },
  { id: "/side", path: "/side", rootLayout: true, layouts: [root], page: side },
  { id: "not-found", path: "/_not-found", rootLayout: true, layouts: [root], page: missing },
];
