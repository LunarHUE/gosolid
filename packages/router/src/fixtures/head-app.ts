// Routes whose titles go through titleTemplate: the app's head, a nested
// layout's template, an override and an opt-out. router.ssr.test.tsx renders
// each path on the server and router.test.ts navigates to each in jsdom; both
// expect the titles in `titles`.
import type { JSX } from "@solidjs/web";
import type { HeadDescriptor } from "../index.js";
import type { ClientRoute, RouteModule } from "../router.js";

/** What the app passes to `<RouterProvider head>`: a default title and a suffix. */
export const appHead: HeadDescriptor = { titleTemplate: (title) => (title === undefined ? "My App" : `${title} · My App`) };

const docsLayout: RouteModule = {
  default: (props: { readonly children?: JSX.Element }) => props.children,
  route: { head: { title: "Docs", titleTemplate: "%s · Docs · My App" } },
};

const page = (name: string, head?: HeadDescriptor): RouteModule => ({ default: () => name, route: head === undefined ? {} : { head } });

export const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", page: page("home") },
  { id: "/certs", path: "/certs", page: page("certs", { title: "TLS certificates" }) },
  { id: "/login", path: "/login", page: page("login", { title: "Sign in", titleTemplate: null }) },
  { id: "/docs", path: "/docs", layouts: [docsLayout], page: page("docs") },
  { id: "/docs/intro", path: "/docs/intro", layouts: [docsLayout], page: page("intro", { title: "Intro" }) },
  { id: "/docs/print", path: "/docs/print", layouts: [docsLayout], page: page("print", { title: "Print view", titleTemplate: null }) },
];

/** Each path, and the title the server renders and the client sets for it. */
export const titles: readonly (readonly [path: string, title: string])[] = [
  // No route sets a title, so the app's template makes the default.
  ["/", "My App"],
  ["/certs", "TLS certificates · My App"],
  // The page opts out of the app's template.
  ["/login", "Sign in"],
  // The layout's own title goes through the app's template, not its own.
  ["/docs", "Docs · My App"],
  // The layout's template replaces the app's for the pages inside it.
  ["/docs/intro", "Intro · Docs · My App"],
  ["/docs/print", "Print view"],
];
