// The client's route table. Each entry mirrors a page in src/routes: its
// RouteRegistry id, the Go pattern routes.json gives it, and its layouts,
// outermost first. Modules load on first use, so each page is its own chunk.
import type { ClientRoute, RouteModule, RouteModuleSource } from "@lunarhue/solidgo/router";

type Load = () => Promise<RouteModule>;

// Route modules export a component and data, which is what RouteModule reads.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const lazy = (load: () => Promise<unknown>): Load => load as Load;

const root = lazy(() => import("./routes/layout.tsx"));
const authed = lazy(() => import("./routes/(authed)/layout.tsx"));

export const routes: readonly ClientRoute[] = [
  { id: "/", path: "/{$}", layouts: [root], page: lazy(() => import("./routes/(public)/page.tsx")) },
  { id: "/login", path: "/login", layouts: [root], page: lazy(() => import("./routes/(public)/login/page.tsx")) },
  { id: "/machines", path: "/machines", layouts: [root, authed], page: lazy(() => import("./routes/(authed)/machines/page.tsx")) },
  {
    id: "/machines/[id]",
    path: "/machines/{id}",
    layouts: [root, authed],
    page: lazy(() => import("./routes/(authed)/machines/[id]/page.tsx")),
  },
  { id: "/settings", path: "/settings", layouts: [root, authed], page: lazy(() => import("./routes/(authed)/settings/page.tsx")) },
  { id: "/admin", path: "/admin", layouts: [root, authed], page: lazy(() => import("./routes/(authed)/admin/page.tsx")) },
];

/** Turns a Go pattern such as `/machines/{id}` into a regexp with one group per param. */
function compile(path: string): { readonly re: RegExp; readonly names: readonly string[] } {
  const names: string[] = [];
  const body = path
    .split("/")
    .map((segment) => {
      if (segment === "{$}") return "";
      const param = /^\{(\w+)(\.\.\.)?\}$/.exec(segment);
      if (param === null) return segment.replaceAll(/[.*+?^$()|[\]\\]/g, String.raw`\$&`);
      names.push(param[1] ?? "");
      return param[2] === undefined ? "([^/]+)" : "(.*)";
    })
    .join("/");
  return { re: new RegExp(`^${body}$`), names };
}

const compiled = routes.map((route) => ({ route, ...compile(route.path) }));

/** The route `pathname` matches and its params, if any. */
export function matchRoute(pathname: string): { readonly route: ClientRoute; readonly params: Record<string, string> } | undefined {
  for (const { route, re, names } of compiled) {
    const found = re.exec(pathname);
    if (found === null) continue;
    const params: Record<string, string> = {};
    names.forEach((name, i) => {
      params[name] = decodeURIComponent(found[i + 1] ?? "");
    });
    return { route, params };
  }
  return undefined;
}

const loadSource = async (source: RouteModuleSource): Promise<RouteModule> => (typeof source === "function" ? source() : source);

/**
 * The route table with the modules of the route at `pathname` already
 * loaded. The server renders that route right away instead of a loading
 * state, and the client hydrates with the same modules in hand, so both
 * sides render the same tree.
 */
export async function routesFor(pathname: string): Promise<readonly ClientRoute[]> {
  const found = matchRoute(pathname);
  if (found === undefined) return routes;
  const [page, ...layouts] = await Promise.all([found.route.page, ...(found.route.layouts ?? [])].map(loadSource));
  if (page === undefined) return routes;
  const loaded: ClientRoute = { ...found.route, page, layouts };
  return routes.map((route) => (route === found.route ? loaded : route));
}
