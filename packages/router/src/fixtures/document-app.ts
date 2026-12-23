// Apps with a root layout for the document round trip: document.ssr.test.tsx
// renders them through createServerEntry into document-*.html, and
// document.test.ts hydrates those pages with hydrateApp. Written with
// createComponent, not JSX, so both builds of Solid run the same code and
// allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, createSignal, merge, type Component } from "solid-js";
import { createMemoryHistory, Head, Link, RouterView, Scripts, type ClientRoute, type RouteModule, type RouterHistory } from "../router.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, props: Record<string, unknown>): JSX.Element => createComponent(Tag, merge({ component }, props));

/** How often a root layout has mounted, and the history of the secondary view the last one renders. */
export const shellState: { mounts: number; side: RouterHistory | undefined } = { mounts: 0, side: undefined };

// The root layout: a counter and a link in the header, the page view's
// content in <main>, and a secondary view in <aside>.
function Shell(props: { readonly children?: JSX.Element }): JSX.Element {
  shellState.mounts += 1;
  const side = createMemoryHistory(["/about?q=two"]);
  shellState.side = side;
  const [count, setCount] = createSignal(0);
  return [
    tag("header", {
      class: "top",
      get children() {
        return [
          tag("button", {
            class: "count",
            onClick: () => setCount((n) => n + 1),
            get children() {
              return String(count());
            },
          }),
          createComponent(Link<"/docs/[...path]">, { to: "/docs/[...path]", params: { path: "guide" }, children: "Docs" }),
        ];
      },
    }),
    tag("main", {
      get children() {
        return props.children;
      },
    }),
    tag("aside", {
      get children() {
        return createComponent(RouterView, { name: "side", history: side });
      },
    }),
  ];
}

// A root layout that renders the whole document, with a reactive attribute
// on <html>, for unsafeHydrateDocument.
function HtmlShell(props: { readonly children?: JSX.Element }): JSX.Element {
  shellState.mounts += 1;
  const [theme, setTheme] = createSignal("dark");
  return tag("html", {
    lang: "de",
    get "data-theme"() {
      return theme();
    },
    get children() {
      return [
        tag("head", {
          get children() {
            return createComponent(Head, {});
          },
        }),
        tag("body", {
          get children() {
            return [
              tag("button", {
                class: "theme",
                onClick: () => setTheme((now) => (now === "dark" ? "light" : "dark")),
                children: "Toggle",
              }),
              tag("main", {
                get children() {
                  return props.children;
                },
              }),
              createComponent(Scripts, {}),
            ];
          },
        }),
      ];
    },
  });
}

const page = (name: string): RouteModule => ({
  route: name === "about" ? { data: { result: { capability: "search", input: { q: { $search: "q" } } } } } : {},
  default: () =>
    tag("p", {
      class: name,
      children: name,
    }),
});

const paths: readonly (readonly [id: string, path: string, page: string])[] = [
  ["/", "/", "home"],
  ["/about", "/about", "about"],
  ["/help", "/help", "help"],
  ["/docs/[...path]", "/docs/{path...}", "docs"],
];

const table = (layout: RouteModule): readonly ClientRoute[] =>
  paths.map(([id, path, name]) => ({ id, path, rootLayout: true, layouts: [layout], layoutIds: ["src/routes/layout.tsx"], page: page(name) }));

/** Routes under a root layout that renders inside #app. */
export const routes = table({ default: Shell });

/** Routes under a root layout that renders <html>. */
export const documentRoutes = table({ default: HtmlShell });
