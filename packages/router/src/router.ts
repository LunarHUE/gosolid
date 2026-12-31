// The `@lunarhue/gosolid/router` entry: `<RouterProvider>`, `<RouterView>`,
// `<Link>`, `useNavigate()`, `usePreload()`, `useSearchParam()`,
// `useBeforeLeave()`, the hooks that read a view's location, params, matched
// route, navigation, status and revalidation state, `matchRoutes()` and
// `preloadRoutes()` for route tables, and `<Head>` and `<Scripts>` for a
// root layout that renders `<html>` itself under `unsafeHydrateDocument`.
//
// Written with createComponent instead of JSX, so the published files hold no
// compiled DOM or SSR templates and work under any Solid JSX setup, on the
// client and in server rendering alike. Each view renders its layouts and page
// as an ordinary Solid subtree, so `useContext()` inside a view sees providers
// above the router and those its layouts render.
import { className as writeClass, Dynamic, getHydrationWriter, isServer, takeHydrationValue, useHead, type JSX } from "@solidjs/web";
import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  createRenderEffect,
  createRoot,
  createSignal,
  Errored,
  isHydratable,
  isHydrating,
  mapArray,
  merge,
  NotReadyError,
  omit,
  onCleanup,
  onSettled,
  Show,
  untrack,
  useContext,
  type Accessor,
  type Component,
} from "solid-js";
import { adoptLayouts, createSharedDataCache, type DataCacheEntry, type SharedDataCache } from "./cache.js";
import { getClientCapability } from "./capabilities.js";
import { createHydrated } from "./client-only.js";
import { hrefOf, updateHistory, type BeforeLeaveListener, type BeforeLeaveOptions, type HistoryLocation, type RouterHistory } from "./history.js";
import { afterShell, DataLoadError, errorCode, loadDocument, pageStays, urlsAhead, type DataLoadResult } from "./data-client.js";
import { applyHead, headTags, mergeHeads } from "./head.js";
import {
  appendSearch,
  buildHref,
  formatHash,
  formatSearch,
  type BackDestination,
  type HrefArgs,
  type HrefOptions,
  type RouteId,
  type RouteParams,
  type UntypedHrefOptions,
} from "./href.js";
import type { DataDescriptor, DataErrorCode, DataRead, HeadDescriptor, JsonValue, MetaInput, MiddlewareContextValue, StandardSchemaV1 } from "./index.js";
import {
  dataSearch,
  isRecord,
  layoutData,
  layoutKey,
  layoutParams,
  notFoundKey,
  readAdapter,
  resolveInput,
  routeData,
  routeKey,
  serverLocations,
  sharedEntries,
  trackView,
  unloadedRoutes,
  type AnyReadAdapter,
  type Descriptors,
  type LayoutData,
} from "./internal.js";
import { matchRoutes, NOT_FOUND_ROUTE_ID, notFoundRoute, withRoutePaths, type TrailingSlash } from "./match.js";
import { parseQuery, pathKey, resolvePath, searchFrom } from "./query.js";
import { applyTrailingSlash, publishTrailingSlash } from "./trailing-slash.js";

export {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  type BeforeLeaveEvent,
  type BeforeLeaveListener,
  type BeforeLeaveOptions,
  type BrowserHistoryOptions,
  type HistoryAction,
  type HistoryLocation,
  type HistoryTarget,
  type HistoryUpdate,
  type HistoryWindow,
  type HistoryWindowEntry,
  type LeaveGuard,
  type QueryViewHistory,
  type RouterHistory,
} from "./history.js";
export {
  createScrollManager,
  type OnNavigate,
  type ScrollManager,
  type ScrollManagerOptions,
  type ScrollPosition,
  type ScrollTarget,
} from "./scroll.js";
export {
  createSharedDataCache,
  type AcquireOptions,
  type DataCacheEntry,
  type SharedDataCache,
  type SharedDataCacheOptions,
} from "./cache.js";
export { Head, Scripts, type DocumentProps } from "./document.js";
export { MANAGED_ATTR } from "./head.js";
export type { HeadDescriptor, HeadLink, HeadMeta } from "./index.js";
export { matchRoutes, NOT_FOUND_ROUTE_ID, notFoundRoute, type MatchableRoute, type TrailingSlash } from "./match.js";

// ---------------------------------------------------------------------------
// Route definitions.
// ---------------------------------------------------------------------------

/** A page's or layout's `route`, as the router reads it. `defineRoute` returns one. */
export interface RouteConfig {
  /**
   * Middleware rules and AppMeta. Go and the Vite plugin read the rules;
   * `useRouteMeta()` and `useRouteMatches()` hand the whole object to components.
   */
  readonly meta?: unknown;
  /**
   * The keys a page gets reads of as `data`. A layout gets reads of its own
   * keys, apart from the page's.
   */
  readonly data?: { readonly [key: string]: DataDescriptor };
  /** The page's query schema. A layout's is not read. */
  readonly search?: StandardSchemaV1;
  /**
   * Title, `titleTemplate`, `<meta>` and `<link>` tags, or a function of the
   * level's params, search, data and context that returns them. Layouts and
   * page merge, outermost first.
   */
  readonly head?: HeadDescriptor | ((args: never) => HeadDescriptor);
  /** Where `navigate.back()` goes without a known entry to go back to. The page's comes first, then the nearest layout's. */
  readonly back?: BackDestination | ((args: never) => BackDestination | undefined);
}

/** What a route's page or layout file exports, as the router reads it. */
export interface RouteModule {
  /** The page or layout component. */
  readonly default: (props: never) => JSX.Element;
  /** The `route` export. */
  readonly route?: RouteConfig;
}

/** A module, or a function that imports it on first use. */
export type RouteModuleSource = RouteModule | (() => Promise<RouteModule>);

/** One route the router can render. */
export interface ClientRoute {
  /** The RouteRegistry id, such as `/machines/[id]`. */
  readonly id: string;
  /** The Go pattern it serves, such as `/machines/{id}`. */
  readonly path: string;
  /** Set for a `[[...name]]` route: it also matches `path` without its final `{name...}`, with the param `""`. */
  readonly optionalSplat?: boolean | undefined;
  readonly page: RouteModuleSource;
  /** The layouts around the page, outermost first. */
  readonly layouts?: readonly RouteModuleSource[];
  /**
   * The file of each of `layouts`, relative to the app root, as routes.json
   * lists it, such as `src/routes/(auth)/layout.tsx`. The Vite plugin sets
   * it, and `useRouteMatches()` gives it as each layout's id. Its `[name]`
   * folders are the params the layout belongs to: when one changes, the
   * layout's data loads again. Without it the router guesses them from the
   * paths of the routes with the layout, and leaves out a param that ends
   * all of those paths, so set it for a layout in such a folder.
   */
  readonly layoutIds?: readonly string[];
  /**
   * Whether `layouts[0]` is the app's root layout, `src/routes/layout.tsx`.
   * It renders once, in the outermost view: a `<RouterView>` inside another
   * view, such as a secondary view the root layout renders, leaves it out.
   * The Vite plugin sets it.
   */
  readonly rootLayout?: boolean | undefined;
  /**
   * The `error.tsx` modules in scope, outermost first. Each one is the error
   * boundary of its level in `errorLevels`: it renders in place of that
   * level when anything at or below it throws.
   */
  readonly errors?: readonly RouteModuleSource[];
  /**
   * For each of `errors`, the level its boundary wraps, as an index into
   * `[...layouts, page]`. An `error.tsx` sits below its own folder's layout,
   * so a crash under it leaves that layout on screen. Defaults to the page's
   * level for every error module. Where two share a level, the nearest wins.
   */
  readonly errorLevels?: readonly number[];
  /** The page's data keys. Defaults to the page module's `route.data`. */
  readonly data?: { readonly [key: string]: DataDescriptor };
}

/** The events of Vite's `import.meta.hot` the router listens to. */
export interface HotEvents {
  on(event: "gosolid:server-restarted", listener: () => void): void;
  off?(event: "gosolid:server-restarted", listener: () => void): void;
}

/** One layout or page of the route a view shows, as `useRouteMatches()` lists them. */
export interface RouteMatchEntry {
  /**
   * The route's id for the page, such as `/machines/[id]`. For a layout, its
   * file from `ClientRoute.layoutIds`, or `layout:<i>` for the layout at
   * index i of a route table without them.
   */
  readonly id: string;
  readonly kind: "layout" | "page";
  /** The module's own `route.meta`, or `{}` without one. */
  readonly meta: MetaInput;
}

/** A route matched against a pathname. */
export interface RouteMatch {
  readonly route: ClientRoute;
  readonly params: { readonly [name: string]: string };
}

/**
 * Props of the component `error.tsx` exports. It shows what a component below
 * it threw, or the `DataLoadError` of a required data key that failed.
 */
export interface RouteErrorProps {
  readonly error: unknown;
  /** Renders the boundary's content again, and loads the route's failed data keys again. */
  readonly reset: () => void;
  readonly params: { readonly [name: string]: string };
}

/** Props of a `<RouterView status>` component. */
export interface ViewStatusProps {
  /** The HTTP status the middleware answered with, such as 403. */
  readonly status: number;
  readonly pathname: string;
}

// The modules `preloadRoute` loaded, by their import. The other routes of the
// table still name a shared layout by it, and the router finds it here.
const preloaded = new WeakMap<() => Promise<RouteModule>, RouteModule>();

async function loadSource(source: RouteModuleSource): Promise<RouteModule> {
  if (typeof source !== "function") return source;
  const module = await source();
  preloaded.set(source, module);
  return module;
}

/**
 * The route table with the modules of the route `pathname` matches already
 * loaded: its layouts, error modules and page, or the not-found route's when
 * nothing matches. The server renders that route at once instead of a
 * loading state, and the client hydrates with the same modules in hand, so
 * both render the same tree.
 */
export async function preloadRoutes(routes: readonly ClientRoute[], pathname: string): Promise<readonly ClientRoute[]> {
  const target = matchRoutes(routes, pathname)?.route ?? notFoundRoute(routes);
  return target === undefined ? routes : preloadRoute(routes, target.id);
}

/** `preloadRoutes` for the route with id `id`, found by id rather than by path. */
export async function preloadRoute(routes: readonly ClientRoute[], id: string): Promise<readonly ClientRoute[]> {
  const target = routes.find((route) => route.id === id);
  if (target === undefined) return routes;
  const layouts = target.layouts ?? [];
  const errors = target.errors ?? [];
  const loaded = await Promise.all([...layouts, ...errors, target.page].map(loadSource));
  const page = loaded.at(-1);
  if (page === undefined) return routes;
  const ready: ClientRoute = {
    ...target,
    page,
    layouts: loaded.slice(0, layouts.length),
    errors: loaded.slice(layouts.length, -1),
  };
  return withRoutePaths(
    routes.map((route) => (route === target ? ready : route)),
    routes,
  );
}

// ---------------------------------------------------------------------------
// Contexts.
// ---------------------------------------------------------------------------

/** One mounted `<RouterView>`. */
export interface ViewHandle {
  readonly name: string;
  readonly history: RouterHistory;
  /** The entry the view shows. Reactive. */
  readonly location: Accessor<HistoryLocation>;
  /** The params its route matched. While a status shows, those of the route before if any of its layouts stay, as `context` is. Reactive. */
  readonly params: Accessor<{ readonly [name: string]: string }>;
  /** Where it is moving until the route's chunks, middleware and every loader have answered, else undefined. `location` moves on at the first loader's answer. Reactive. */
  readonly pending: Accessor<HistoryLocation | undefined>;
  /**
   * The middleware context of the route it shows, which its pages and layouts
   * get as `context`: what `/_data` sent for the path. Until the view has
   * loaded the path from there, it is the context the server rendered the path
   * with, or the router's if the server gave none per view. It is empty while a
   * view beside the page waits for one, and nothing of its route is mounted
   * then. Reactive.
   */
  readonly context: Accessor<{ readonly [name: string]: unknown }>;
  /**
   * The HTTP status the middleware turned the shown path away with, such as
   * 403, or undefined while the view shows a route. Reactive.
   */
  readonly status: Accessor<number | undefined>;
  /**
   * The layouts and page of the route it shows, outermost first, with each
   * one's `route.meta`. Layouts `skipLayout` leaves out are still listed.
   * Empty until the first route loads, and without the page while a status
   * shows in its place. Reactive.
   */
  readonly matches: Accessor<readonly RouteMatchEntry[]>;
  /**
   * The `route.meta` of `matches` merged as routes.json merges it: an inner
   * layout, and then the page, overrides an outer one key by key. Reactive.
   */
  readonly meta: Accessor<MetaInput>;
}

/**
 * When a `<Link>` loads its route ahead of a click. `intent` loads chunks and
 * data once the pointer rests on it or it takes focus, `viewport` once it
 * scrolls into view, once more for each new target it gets while mounted, and `chunks` loads only the route's chunks on intent.
 * False never preloads.
 */
export type PreloadMode = "intent" | "viewport" | "chunks" | false;

/** What `preload()` loads: chunks and `/_data` (`all`, the default), or only `chunks`. */
export interface PreloadOptions {
  readonly mode?: "all" | "chunks";
}

/**
 * Loads a route's chunks and data ahead of a navigation, typed like `href`:
 * `preload("/machines/[id]", { params: { id: "m1" } })`. A redirect or status
 * from the middleware is dropped quietly, never shown or followed.
 */
export type Preload = <const Route extends RouteId>(route: Route, ...args: HrefArgs<Route, PreloadOptions>) => Promise<void>;

/** What `<RouterProvider>` gives the views and links under it. */
export interface Router {
  readonly cache: SharedDataCache;
  /**
   * The provider's `history`, which a `<RouterView>` without its own
   * follows. The generated entries pass a memory history at the request URL
   * on the server and the browser's history on the client.
   */
  readonly history: RouterHistory | undefined;
  /**
   * The middleware context the server rendered the page with. Reactive. Each view
   * moves on to the context `/_data` sends for the paths it navigates to;
   * see `ViewHandle.context`.
   */
  readonly context: Accessor<{ readonly [name: string]: unknown }>;
  /** The route `pathname` matches, if any. */
  match(pathname: string): RouteMatch | undefined;
  /** Loads a route's chunks and data ahead of a navigation. See `Preload`. */
  readonly preload: Preload;
  /**
   * The view called `name`, or the default one: `page`, else the first
   * mounted. Reactive: it changes as views mount and unmount.
   */
  view(name?: string): ViewHandle | undefined;
  /**
   * Loads the data of the views on `path` again, with or without its trailing
   * slash, or of every view, and drops cached copies of it. A view keeps its current data on screen until the new
   * data comes in. One still loading its next page loads that page's data
   * again, and one the middleware stopped with a status asks again. A redirect
   * frame, such as an expired session's, moves the view there. Resolves when
   * every view has its new data or moved. A call that a later one overtakes
   * resolves with the later one. When the answer is a full page load, as for a
   * server on another build, it rejects with a `DataLoadError` if the user
   * cancels that load, and otherwise the page goes away first.
   *
   * `path` may hold spaces and non-ASCII characters raw or percent-encoded.
   * It is decoded once, so a param that can hold `/`, `?`, `#` or `%` has to
   * be encoded, as `href()` does.
   */
  revalidate(path?: string): Promise<void>;
}

const RouterContext = /* @__PURE__ */ createContext<Router>();
const ViewContext = /* @__PURE__ */ createContext<ViewHandle | null>(null);

/** The router of the nearest `<RouterProvider>`. Throws outside one. */
export function useRouter(): Router {
  return useContext(RouterContext);
}

/** The nearest `<RouterView>`, or null outside every view. */
export function useView(): ViewHandle | null {
  return useContext(ViewContext);
}

// ---------------------------------------------------------------------------
// <RouterProvider>
// ---------------------------------------------------------------------------

/** A route Go matched: its id and params. */
export interface ServerRoute {
  readonly id: string;
  readonly params: { readonly [name: string]: string };
  /** No middleware runs for the route's `meta`, or for the not-found page in its place. Without it, some may. */
  readonly clientMetaOnly?: boolean;
}

/** Props of `<RouterProvider>`. */
export interface RouterProviderProps {
  /**
   * Every route, as `virtual:gosolid/routes` exports them. A route with the id
   * `not-found` is never matched by path; a view shows it when nothing else
   * matches.
   */
  readonly routes: readonly ClientRoute[];
  /** The history a `<RouterView>` without its own follows. See `Router.history`. */
  readonly history?: RouterHistory | undefined;
  /** Shared by every view under the provider. Defaults to a new cache. */
  readonly cache?: SharedDataCache;
  /**
   * The middleware context of the page, which its layouts and page get as
   * `context`. On the client it defaults to the one the server sent, and one
   * passed here replaces that. It doesn't replace the context of a view beside
   * the page when the server gave contexts per view, which `createServerEntry`
   * does: see `serverContexts`. Otherwise it is every view's. A context from
   * `/_data` replaces it either way.
   */
  readonly context?: { readonly [name: string]: unknown } | undefined;
  /** Pass `import.meta.hot` in dev, so a Go server restart reloads the data on screen. */
  readonly hot?: HotEvents | undefined;
  /**
   * On the server, the route Go matched for each view's pathname, which
   * `createServerEntry` sets from the render request. A view on one of
   * these pathnames renders Go's route, so the page shows what Go loaded
   * data and ran middleware for. An id of `""` or `not-found` shows the
   * not-found route. The client ignores it.
   */
  readonly serverRoutes?: ReadonlyMap<string, ServerRoute> | undefined;
  /**
   * On the server, the middleware context of each view, the page's included,
   * by the view's pathname, which `createServerEntry` sets from the render
   * request. A view on one of these pathnames gets that context. A view beside
   * the page on any other renders its `fallback` until `/_data` sends one.
   * Without the prop, every view gets `context`. The page carries them to the
   * browser. The client ignores the prop.
   */
  readonly serverContexts?: ReadonlyMap<string, { readonly [name: string]: unknown }> | undefined;
  /**
   * A data load a view holds ended with an HTTP status instead of data, such
   * as a 401 when the session expired. The view still shows the status in
   * place of the page. Navigations, revalidations, `retry()` and dev server
   * restarts all report here; preloads never do.
   */
  readonly onStatus?: ((status: number, path: string) => void) | undefined;
  /**
   * A data load a view holds ended in a redirect frame, such as an expired
   * session's `/login?next=...`. Defaults to replacing the view's location
   * with `location`, or to loading it in full when no route matches it, as for
   * a page a plain Go handler serves. Pass one to show a sign-in dialog or save a draft first;
   * the view then stays where it is. It sees the same loads `onStatus` does.
   */
  readonly onRedirect?: ((location: string, path: string) => void) | undefined;
  /**
   * The app's head, outside every route's: a default `title`, a
   * `titleTemplate` for every route's title, and `<meta>` and `<link>` tags
   * for every page. The routes' heads merge into it as a nested layout's
   * would. A view that sets the head uses it. `createServerEntry` and
   * `hydrateApp` take the same option; pass both the same head.
   */
  readonly head?: HeadDescriptor | undefined;
  /**
   * The trailing-slash policy links and navigation follow. Go's
   * `gosolid.WithTrailingSlash` sets it, `createServerEntry` applies it and
   * the page carries it to the browser, so pass it only from a hand-written
   * `__render`, as `req.trailingSlash`.
   */
  readonly trailingSlash?: TrailingSlash | undefined;
  /** How a `<Link>` without `preload` preloads. Defaults to `intent`. */
  readonly defaultPreload?: PreloadMode | undefined;
  /** How long, in milliseconds, the pointer or focus rests on a link before `intent` preloads. Defaults to 50. */
  readonly defaultPreloadDelay?: number | undefined;
  readonly children?: JSX.Element;
}

// Keys of the values a server render hands the client through Solid's
// hydration channel (getHydrationWriter on the server, takeHydrationValue on
// the client).
const CONTEXT_KEY = "gosolid:context";
const VIEW_CONTEXTS_KEY = "gosolid:view-contexts";
const dataKey = (path: string): string => `gosolid:data:${path}`;
// The path a view's data is under, by its path and whole query. Only the
// route's modules tell which part of the query that has.
const pathOfKey = (whole: string): string => `gosolid:path:${whole}`;
const wholePath = ({ pathname, search }: HistoryLocation): string => pathKey(pathname) + dataSearch(undefined, search);

type Context = { readonly [name: string]: unknown };

/** What a server render left the client under `key`, once. */
function renderedValue<T>(taken: ReturnType<typeof takeHydrationValue<T>>): T | undefined {
  return taken?.status === "resolved" ? taken.value : undefined;
}

const identity = <T>(value: T): T => value;

// The entries for a query the server's middleware answered, so its context is theirs too.
const fromServer = new WeakSet<DataCacheEntry>();
const isFromServer = (entry: DataCacheEntry | undefined): boolean => entry !== undefined && fromServer.has(entry);

type ErrorCodes = { readonly [key: string]: DataErrorCode };

/** What a server render hands the client of one path's data: each value by key, and how the rest failed. */
interface Handoff {
  readonly values: { readonly [key: string]: JsonValue };
  /** The keys the server's HTML shows as failed. */
  readonly errors?: ErrorCodes;
  /** The keys that failed once the HTML was on its way, and take over the view. It shows them as still loading. */
  readonly late?: ErrorCodes;
  /** The entry's `notFoundContext`, if it has one. */
  readonly notFoundContext?: MiddlewareContextValue | null;
  /** Whether no middleware had a part in it, though the route has `meta`. */
  readonly clientMetaOnly?: boolean;
}

const isLoader = (source: RouteModuleSource): source is () => Promise<RouteModule> => typeof source === "function";

const dataOf = (module: RouteModule): Descriptors | undefined => module.route?.data;

const isModule = (module: RouteModule | Promise<RouteModule>): module is RouteModule => !(module instanceof Promise);

const pathnameKey = (path: string): string => pathKey(path.replace(/\?.*$/s, ""));

const byPathKey = <T>(map: ReadonlyMap<string, T> | undefined): ReadonlyMap<string, T> | undefined =>
  map && new Map([...map].map(([path, value]) => [pathKey(path), value]));

/** Where a route's data is cached and loaded from, and what the cache needs of its layouts. */
interface DataPlan {
  /** The pathname as `pathKey` spells it, plus the query params the route's data reads. */
  readonly path: string;
  readonly layouts?: readonly (LayoutData | undefined)[] | undefined;
  /** Whether a layout's module is still loading, so `layouts` may miss its data. */
  readonly layoutsPending?: boolean;
  /** `path`, then the view's whole query and the page's, sorted by name, each after a `#`. */
  readonly fullPath: string;
}

// `modules` are the route's layouts and page, as `router.load` gives them.
// `own` are the params of each layout, as `router.layoutParams` gives them.
// Until every one is in, the route's data is unknown, so the whole query goes
// with the path. The layouts that are in still give their levels, so their data
// is reused while the rest load. `known` is the path, when the server said it.
function plan(
  route: ClientRoute,
  modules: readonly (RouteModule | Promise<RouteModule>)[],
  own: readonly string[],
  params: { readonly [name: string]: string },
  pathname: string,
  search: string,
  pageSearch = search,
  known?: string,
): DataPlan {
  const data = modules.map((module) => (isModule(module) ? dataOf(module) : undefined));
  const layouts = data.slice(0, -1);
  const path = known ?? pathKey(pathname) + (modules.every(isModule) ? dataSearch(routeData(route.data ?? data.at(-1), layouts), search) : search);
  return {
    path,
    layouts: layoutData(layouts, own, params, search),
    layoutsPending: !modules.slice(0, -1).every(isModule),
    fullPath: `${path}#${dataSearch(undefined, search)}#${dataSearch(undefined, pageSearch)}`,
  };
}

// Tells hooks and adapters apart in the id of a call.
const objectIds = new WeakMap<object, number>();
let objectCount = 0;

function objectId(object: object): number {
  let id = objectIds.get(object);
  if (id === undefined) objectIds.set(object, (id = objectCount += 1));
  return id;
}

/** A hydrate hook's call for one key of an entry, shared by every view and preload that has it. */
interface HydrateCall {
  holders: number;
  /** The last value the hook got, in an object since null is one. */
  sent?: { readonly value: JsonValue };
  stop?: () => void;
}

// Outlives the views that show an entry, so a value the hook already has
// isn't handed to it again when one comes back to the entry.
const hydrateCalls = new WeakMap<DataCacheEntry, Map<string, HydrateCall>>();

// Hands each value of `entry` for a key whose capability has a hydrate hook
// to the hook, once: those in already, then each that arrives until the
// returned function runs.
function hydrateEntry(
  entry: DataCacheEntry,
  descriptors: Descriptors,
  params: { readonly [name: string]: string },
  search: string,
): (() => void) | undefined {
  const stops: (() => void)[] = [];
  // Empties the list, so a second call can't let go of another view's hold.
  const stopAll = (): void => stops.splice(0).forEach((stop) => stop());
  for (const [key, descriptor] of Object.entries(descriptors)) {
    const hooks = getClientCapability(descriptor.capability);
    if (hooks?.hydrate === undefined) continue;
    const input = resolveInput(descriptor, params, search);
    const id = JSON.stringify([key, objectId(hooks), descriptor.capability, input]);
    let calls = hydrateCalls.get(entry);
    if (calls === undefined) hydrateCalls.set(entry, (calls = new Map()));
    const call: HydrateCall = calls.get(id) ?? { holders: 0 };
    calls.set(id, call);
    const deliver = (value: JsonValue): void => {
      call.sent = { value };
      try {
        hooks.hydrate?.(input, value);
      } catch (error) {
        // The hook doesn't have it, so the next view to show the entry tries again.
        delete call.sent;
        throw error;
      }
    };
    const value = entry.values.get(key);
    if (value !== undefined && call.sent?.value !== value) {
      try {
        deliver(value);
      } catch (error) {
        stopAll();
        throw error;
      }
    }
    call.holders += 1;
    // Again for each holder: the cache clears the listeners of an entry it drops.
    call.stop?.();
    call.stop = entry.listen((arrived, next) => {
      if (arrived === key) deliver(next);
    });
    stops.push(() => {
      call.holders -= 1;
      if (call.holders === 0) call.stop?.();
    });
  }
  return stops.length === 0 ? undefined : stopAll;
}

/** Provides routes, the shared data cache and navigation to the views and links under it. */
export function RouterProvider(props: RouterProviderProps): JSX.Element {
  const cache = untrack(() => props.cache) ?? createSharedDataCache();
  const routes = untrack(() => props.routes);
  applyTrailingSlash(routes, untrack(() => props.trailingSlash));
  if (isServer && isHydratable()) publishTrailingSlash();
  // A module once it's in, so a route whose modules are all in resolves at once.
  const modules = new Map<() => Promise<RouteModule>, RouteModule | Promise<RouteModule>>();
  const views = new Map<string, InternalView>();
  // Bumped as views mount and unmount, so a <Link> rendered before the view
  // it names, such as a page link to a drawer below the page, finds it.
  const [viewsChanged, bumpViews] = createSignal(0, { ownedWrite: true });
  // A server render runs once, so it has nothing to run again.
  const bump = (): void => {
    if (!isServer) bumpViews((n) => n + 1);
  };

  // The server sends the context it rendered with; the client adopts it when
  // the app passes none of its own.
  let hydratedContext: Context | undefined;
  // The contexts of the views the server rendered, by pathKey.
  let viewContexts: ReadonlyMap<string, Context> | undefined;
  if (isServer) {
    const context = untrack(() => props.context);
    viewContexts = byPathKey(untrack(() => props.serverContexts));
    const writer = isHydratable() ? getHydrationWriter() : undefined;
    if (context !== undefined) writer?.write(CONTEXT_KEY, context);
    if (viewContexts !== undefined) writer?.write(VIEW_CONTEXTS_KEY, Object.fromEntries(viewContexts));
  } else {
    hydratedContext = renderedValue(takeHydrationValue<Context>(CONTEXT_KEY));
    const taken = renderedValue(takeHydrationValue<{ readonly [pathname: string]: Context }>(VIEW_CONTEXTS_KEY));
    viewContexts = byPathKey(taken && new Map(Object.entries(taken)));
  }

  // What the server rendered, by dataKey. With middleware also by `<pathname>?`
  // and `fullPath`, and by `path` if `/_data` would get the whole query.
  const rendered = new Map<string, Handoff>();

  let pageUrl: string | undefined;
  let moved = false;

  const serverRoutes = isServer ? byPathKey(untrack(() => props.serverRoutes)) : undefined;

  const load = (source: RouteModuleSource): RouteModule | Promise<RouteModule> => {
    if (!isLoader(source)) return source;
    let found = modules.get(source) ?? preloaded.get(source);
    if (found === undefined) {
      found = source();
      // A failed import is tried again on the next navigation.
      found.then(
        (module) => modules.set(source, module),
        () => modules.delete(source),
      );
      modules.set(source, found);
    }
    return found;
  };

  // The not-found page, for a view whose data finds nothing. A failed import
  // leaves the view its error view instead.
  const notFound = notFoundRoute(routes);
  const [notFoundChanged, bumpNotFound] = createSignal(0, { ownedWrite: true });
  let notFoundLoading = false;
  let notFoundFailed = false;
  // `pathname`, and the same path with or without its trailing slash when
  // both show one route. Each has its own cache entry, since middleware sees
  // the path as it was asked for.
  const spellings = (pathname: string): readonly string[] => {
    const other = pathname.endsWith("/") ? pathname.slice(0, -1) : `${pathname}/`;
    const route = matchRoutes(routes, pathname)?.route;
    return route !== undefined && route === matchRoutes(routes, other)?.route ? [pathname, other] : [pathname];
  };

  const router: InternalRouter = {
    cache,
    history: untrack(() => props.history),
    context: () => props.context ?? hydratedContext ?? {},
    rendered,
    handsOver: ({ pathname, search }) => {
      pageUrl ??= pathname + search;
      moved ||= pathname + search !== pageUrl;
      return !moved;
    },
    serverRoutes,
    contextAt: (entry, pathname, beside) => {
      const at = pathnameKey(entry?.path ?? pathname);
      const found = viewContexts?.get(at);
      const own = entry?.context();
      if (own !== undefined) return own;
      if ((rendered.has(`${at}?`) && !isFromServer(entry)) || (beside && viewContexts !== undefined && found === undefined)) return undefined;
      // The page's own is the provider's, so an app's `context` prop still wins.
      return found === undefined || found === hydratedContext ? router.context() : found;
    },
    match: (pathname) => {
      const matched = serverRoutes?.get(pathKey(pathname));
      if (matched === undefined) return matchRoutes(routes, pathname);
      const route = matched.id === NOT_FOUND_ROUTE_ID ? undefined : routes.find((r) => r.id === matched.id);
      return route && { route, params: { ...matched.params } };
    },
    layoutParams: (route, params) => layoutParams(route, routes, params),
    notFound,
    loadNotFound: () => {
      if (notFound === undefined || notFoundFailed) return undefined;
      const module = load(notFound.page);
      if (isModule(module)) return module;
      if (!notFoundLoading) {
        notFoundLoading = true;
        module
          .catch(() => (notFoundFailed = true))
          .finally(() => {
            notFoundLoading = false;
            bumpNotFound((n) => n + 1);
          });
      }
      notFoundChanged();
      return module;
    },
    head: () => props.head,
    preload: (route, ...[options]) => {
      // PreloadOptions & HrefOptions is UntypedHrefOptions with the route's own keys.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      const untyped = options as (UntypedHrefOptions & PreloadOptions) | undefined;
      return router.preloadPath(buildHref(route, untyped), untyped?.mode);
    },
    async preloadPath(path, mode = "all") {
      if (isServer) return;
      const { pathname, search } = resolvePath(path, "/");
      const found = router.match(pathname);
      if (found === undefined) return;
      const loading = [...(found.route.layouts ?? []), found.route.page].map(load);
      const planWith = (sources: typeof loading): DataPlan =>
        plan(found.route, sources, router.layoutParams(found.route, found.params), found.params, pathname, search);
      const planned = planWith(loading);
      // Which part of a query the data reads is only known once every module
      // is in. Asked for with all of it, middleware could answer for a param
      // the click's own load leaves out, so the data waits for the modules.
      let entry = mode === "all" && (search === "" || loading.every(isModule)) ? cache.prefetch(planned.path, planned) : undefined;
      const loaded = await Promise.all(loading.map(async (module) => module));
      if (mode !== "all") return;
      const known = planWith(loaded);
      if (entry === undefined) {
        // A click that didn't wait for the modules loads the data itself.
        if (cache.has(planned.path)) return;
        entry = cache.prefetch(known.path, known);
      }
      adoptLayouts(entry, known.layouts);
      // Capability caches warm with the preloaded values, as they do for a view.
      const data = routeData(found.route.data ?? loaded.at(-1)?.route?.data, loaded.slice(0, -1).map(dataOf));
      const stop = hydrateEntry(entry, data, found.params, search);
      if (stop === undefined) return;
      if (entry.result === undefined) stop();
      else void entry.result.then(stop);
    },
    preloadMode: () => props.defaultPreload ?? "intent",
    preloadDelay: () => props.defaultPreloadDelay ?? 50,
    view(name) {
      viewsChanged();
      if (name !== undefined) return views.get(name);
      return views.get("page") ?? views.values().next().value;
    },
    revalidate(path) {
      if (isServer) return Promise.resolve();
      const paths = path === undefined ? undefined : spellings(pathKey(resolvePath(path, "/").pathname));
      // A view on its way to another path counts for both.
      const targets = [...views.values()].filter(
        (view) => paths === undefined || [view.location(), view.history.location()].some((at) => paths.includes(pathKey(at.pathname))),
      );
      // Unheld copies go; held ones load afresh on the views' next acquire.
      if (paths === undefined) {
        cache.invalidate();
        for (const view of targets) for (const held of view.held()) cache.invalidate(pathnameKey(held));
      } else for (const spelling of paths) cache.invalidate(spelling);
      return Promise.all(targets.map(async (view) => view.reload())).then(() => undefined);
    },
    load,
    onStatus: (status, path) => props.onStatus?.(status, path),
    trip: createTrip(),
    redirect: (location, path, history) => {
      if (props.onRedirect) {
        props.onRedirect(location, path);
        return false;
      }
      // Go serves what no route here matches, as with a plain handler beside the app.
      if (router.match(resolvePath(location, "/").pathname) === undefined) {
        loadDocument(location, true);
        return true;
      }
      void history.replace(location);
      return false;
    },
    register(view) {
      views.set(view.name, view);
      bump();
      return () => {
        if (views.get(view.name) === view) views.delete(view.name);
        bump();
      };
    },
  };

  if (!isServer) {
    urlsAhead.add(router.trip.ahead);
    onCleanup(() => urlsAhead.delete(router.trip.ahead));
  }

  const hot = untrack(() => props.hot);
  if (hot !== undefined && !isServer) {
    const restarted = (): void => cache.refresh();
    hot.on("gosolid:server-restarted", restarted);
    onCleanup(() => hot.off?.("gosolid:server-restarted", restarted));
  }

  return createComponent(RouterContext, {
    value: router,
    get children() {
      return props.children;
    },
  });
}

interface InternalView extends ViewHandle {
  /** Resolves the history's location again, one the view is still loading too, unless there is nothing to load. */
  reload(): Promise<void>;
  /** The paths of the entries the view shows and loads. */
  held(): readonly string[];
  /** Reads a query string with the schema of the page on screen. Reactive. */
  readSearch(search: string): ReadSearch;
  /** Whether the history knows the entry before. Reactive. */
  canGoBack(): boolean;
  /** The first destination a `route.back` of the route on screen gives, from the page outwards. */
  back(): BackDestination | undefined;
}

/**
 * The moves of the page's URL that no view shows yet. The URL moves first and
 * the views follow once their data is in, so until then it is ahead of what is
 * on screen. A trip starts at the page that is on screen and ends when every
 * view has landed.
 */
interface Trip {
  /** The page's URL left `previous`. */
  depart(history: RouterHistory, previous: HistoryLocation): void;
  /** `attempt` is on its way. */
  join(attempt: object): void;
  joined(attempt: object): boolean;
  /** `attempt` ended. The trip goes on when it `leaves` for a full page load. */
  land(attempt: object, leaves?: boolean): void;
  /** The number of the trip a move made now belongs to. */
  next(): number;
  /** Whether trip `number` is under way. */
  underWay(number: number): boolean;
  /** Whether the URL is on its way back to the page on screen. */
  returning(): boolean;
  /** What takes the URL back, or undefined when it isn't ahead. See `urlsAhead`. */
  readonly ahead: () => (() => Promise<boolean>) | undefined;
}

// How long to wait for the browser to get back to an entry.
const RETURN_MS = 1000;

function createTrip(): Trip {
  const flying = new Set<object>();
  let number = 0;
  let from: { readonly history: RouterHistory; readonly origin: HistoryLocation } | undefined;
  let returning = false;
  const under = (): boolean => from !== undefined && flying.size > 0;

  async function takeBack(history: RouterHistory, origin: HistoryLocation): Promise<boolean> {
    returning = true;
    try {
      const delta = origin.idx - history.location().idx;
      if (delta !== 0) {
        const arrived = new Promise<void>((resolve) => {
          const stop = history.listen(() => done());
          const timer = setTimeout(() => done(), RETURN_MS);
          const done = (): void => {
            stop();
            clearTimeout(timer);
            resolve();
          };
        });
        history.go(delta);
        await arrived;
      }
      // Moves since may have taken the place of the page's entry.
      if (hrefOf(history.location()) !== hrefOf(origin)) await history.replace(hrefOf(origin), origin.state);
      return delta === 0;
    } finally {
      returning = false;
      from = undefined;
    }
  }

  return {
    depart(history, previous) {
      if (returning || under()) return;
      from = { history, origin: previous };
      number += 1;
    },
    join: (attempt) => void flying.add(attempt),
    joined: (attempt) => flying.has(attempt),
    land(attempt, leaves = false) {
      if (flying.delete(attempt) && flying.size === 0 && !leaves) from = undefined;
    },
    next: () => (under() ? number : number + 1),
    underWay: (other) => from !== undefined && other === number,
    returning: () => returning,
    ahead: () => {
      if (from === undefined || !under()) return undefined;
      const { history, origin } = from;
      const at = history.location();
      return at.idx === origin.idx && hrefOf(at) === hrefOf(origin) ? undefined : () => takeBack(history, origin);
    },
  };
}

interface InternalRouter extends Router {
  /** The params in each layout's own folder, as text to compare. */
  layoutParams(route: ClientRoute, params: { readonly [name: string]: string }): readonly string[];
  /** The route `not-found.tsx` makes, if any. */
  readonly notFound: ClientRoute | undefined;
  /** `notFound`'s page module, or its import while that runs. Undefined without one, or when the import failed. Reactive. */
  loadNotFound(): RouteModule | Promise<RouteModule> | undefined;
  /** What the server rendered, which views add as they hydrate: see where RouterProvider makes it. */
  readonly rendered: Map<string, Handoff>;
  /**
   * Whether what the server rendered may still be taken, with the page at
   * `page`. Not once the page has moved: the server answered for the URL it
   * came with, and a view that mounts later would show that for another one.
   */
  handsOver(page: HistoryLocation): boolean;
  /** The provider's `serverRoutes`, by pathKey. */
  readonly serverRoutes: ReadonlyMap<string, ServerRoute> | undefined;
  /**
   * The middleware context a view renders `entry`, or `pathname` without one,
   * with: what `/_data` sent, else what the server rendered the pathname with,
   * else `context`. Undefined when that may be another tenant's: for a view
   * `beside` the page when the server gave contexts per view and none for the
   * path, and when the server's middleware saw another query. Reactive.
   */
  contextAt(entry: DataCacheEntry | undefined, pathname: string, beside: boolean): Context | undefined;
  /** The provider's `head`. */
  head(): HeadDescriptor | undefined;
  /** Preloads a path already built. */
  preloadPath(path: string, mode?: "all" | "chunks"): Promise<void>;
  preloadMode(): PreloadMode;
  preloadDelay(): number;
  load(source: RouteModuleSource): RouteModule | Promise<RouteModule>;
  onStatus(status: number, path: string): void;
  /** Follows a redirect frame of a load `history`'s view holds. Returns whether that loads another page in full. */
  redirect(location: string, path: string, history: RouterHistory): boolean;
  readonly trip: Trip;
  register(view: InternalView): () => void;
}

// ---------------------------------------------------------------------------
// <RouterView>
// ---------------------------------------------------------------------------

/** Props of `<RouterView>`. */
export interface RouterViewProps {
  /** How links and `useNavigate({ view })` name this view. Defaults to `page`. */
  readonly name?: string;
  /**
   * The history the view follows: the browser's, a memory history, or a
   * `createQueryViewHistory` over a query param. Defaults to the provider's
   * `history`. While the history is closed, the view renders nothing.
   */
  readonly history?: RouterHistory | undefined;
  /**
   * Leave the route's layouts out: all of them for true, or the outermost n
   * for a number. A view inside another one, such as a view the root
   * layout renders, always leaves out the root layout.
   */
  readonly skipLayout?: boolean | number;
  /**
   * Whether the page's `route.head` sets the document's title and `<meta>`.
   * Defaults to true for the outermost view without `skipLayout`, so a peek,
   * or any view inside another one, leaves the page's head alone.
   */
  readonly head?: boolean;
  /**
   * Shown while the first route's chunks load. A view beside the page whose
   * path Go's `ResolveViews` left out also shows it until `/_data` sends the
   * route's middleware context, in the server's HTML too.
   */
  readonly fallback?: JSX.Element;
  /** Shown when no route matches, or a required data key finds nothing. Defaults to the `not-found` route, when the routes have one. */
  readonly notFound?: Component<{ readonly pathname: string }>;
  /**
   * Shown in place of the page when the middleware turns a navigation away
   * with a status, such as 403, inside the layouts the new route shares with
   * the one before it. The URL moves to the new path and the title becomes
   * the status. The next navigation clears it. Defaults to a short
   * `<p role="alert">`.
   */
  readonly status?: Component<ViewStatusProps>;
}

interface ViewState {
  readonly location: HistoryLocation;
  /** `stopped`: the middleware answered the path with `httpStatus`. `closed`: the history points nowhere. */
  readonly status: "loading" | "ready" | "not-found" | "stopped" | "closed";
  /** The params and query `entry` was loaded with: when `stopped`, those of the route before. */
  readonly params: { readonly [name: string]: string };
  readonly search: string;
  /** When `stopped`, the params of `location`. */
  readonly stoppedParams?: { readonly [name: string]: string };
  readonly layouts: readonly RouteModule[];
  /** The params in each layout's own folder, from `params`. */
  readonly folderParams?: readonly string[];
  /** Whether `layouts[0]` is the root layout, which a view inside another view leaves out. */
  readonly root?: boolean | undefined;
  /** The error module whose boundary wraps each level of `[...layouts, page]`. */
  readonly boundaries?: readonly (RouteModule | undefined)[];
  readonly page?: RouteModule | undefined;
  readonly route?: ClientRoute;
  readonly entry?: DataCacheEntry | undefined;
  readonly httpStatus?: number;
  /** While loading, whether the server's HTML of the route stays on screen. */
  readonly served?: boolean;
  /** The layouts and page with their meta. Empty while loading or not found. */
  readonly matches: readonly RouteMatchEntry[];
  /** `matches`' meta, merged. */
  readonly meta: MetaInput;
}

// The data of the page itself, without its layouts'.
const pageData = ({ route, page }: ViewState): Descriptors | undefined => route?.data ?? page?.route?.data;

// The head of `module` for `args`, the props of its component.
function headOf(module: RouteModule | undefined, args: object): HeadDescriptor | undefined {
  const own = module?.route?.head;
  // The args type is the route's own; the router builds them for any route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return typeof own === "function" ? own(args as never) : own;
}

// Where the `route.back` of `module` goes for `args`, the match on screen.
function backOf(module: RouteModule | undefined, args: object): BackDestination | undefined {
  const own = module?.route?.back;
  if (typeof own !== "function") return own;
  const destination: (args: never) => BackDestination | undefined = own;
  // The args type is the route's own; the router builds them for any route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return destination(args as never);
}

const NO_META: MetaInput = {};

const bare = (location: HistoryLocation, status: "loading" | "not-found" | "closed"): ViewState => ({
  location,
  status,
  params: {},
  search: "",
  layouts: [],
  matches: [],
  meta: NO_META,
});

// The chain of `route`, outermost first, and its meta merged key by key, the
// way the Vite plugin merges it into routes.json for Go.
function chainOf(route: ClientRoute, layouts: readonly RouteModule[], page: RouteModule | undefined): Pick<ViewState, "matches" | "meta"> {
  const own = (module: RouteModule): MetaInput => {
    const meta = module.route?.meta;
    return isRecord(meta) ? meta : NO_META;
  };
  const matches: RouteMatchEntry[] = layouts.map((layout, i) => ({ id: route.layoutIds?.[i] ?? `layout:${i}`, kind: "layout", meta: own(layout) }));
  if (page !== undefined) matches.push({ id: route.id, kind: "page", meta: own(page) });
  return { matches, meta: mergeMeta(matches) };
}

function mergeMeta(matches: readonly RouteMatchEntry[]): MetaInput {
  return matches.length === 0 ? NO_META : Object.assign({}, ...matches.map((match) => match.meta));
}

function searchObject(search: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of parseQuery(search)) {
    const existing = out[key];
    if (existing === undefined) out[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[key] = [existing, value];
  }
  return out;
}

// Runs a Standard Schema synchronously.
function validate(schema: StandardSchemaV1, value: unknown): StandardSchemaV1.Result<unknown> {
  const result = schema["~standard"].validate(value);
  if (result instanceof Promise) throw new TypeError("gosolid[GS508]: search schema must be sync");
  return result;
}

// The value of one param. `?tag=red` could be "red" or ["red"], so a lone value
// the schema rejects is tried as an array. One it rejects both ways reads as
// what the schema gives for no value, its default.
function parseParam(schema: StandardSchemaV1, raw: string | string[] | undefined): unknown {
  for (const candidate of typeof raw === "string" ? [raw, [raw]] : [raw]) {
    const parsed = validate(schema, candidate);
    if (parsed.issues === undefined) return parsed.value;
  }
  const defaults = validate(schema, undefined);
  return defaults.issues === undefined ? defaults.value : undefined;
}

/** A query as a page's schema reads it. */
interface ReadSearch {
  readonly value: unknown;
  /** The params `value` was parsed from, as text, without those the schema rejected. */
  readonly raw: { readonly [key: string]: string | string[] };
}

function readSearch(schema: StandardSchemaV1 | undefined, search: string): ReadSearch {
  const all = searchObject(search);
  let raw = all;
  if (schema === undefined) return { value: all, raw };
  // As in parseParam, a lone value the schema rejects is tried as an array. A
  // key that is still bad keeps the schema's default, and the good ones keep
  // their values. When that fails too, every key gets its default.
  for (const step of ["wrap", "drop", "empty", "end"]) {
    const parsed = validate(schema, raw);
    if (parsed.issues === undefined) return { value: parsed.value ?? all, raw };
    raw = step === "empty" ? {} : { ...raw };
    for (const { path } of parsed.issues) {
      const first = path?.[0];
      const key = typeof first === "object" ? first.key : first;
      if (typeof key !== "string") continue;
      const value = raw[key];
      if (step === "drop") delete raw[key];
      else if (typeof value === "string") raw[key] = [value];
    }
  }
  return { value: all, raw: {} };
}

// Thrown by a read, this never answers. Solid's server render then ends the
// `<Loading>` boundary around it with the fallback in place, and leaves the
// content to the client, as it does for `ssrSource: "client"`. That option
// itself throws when a memo re-runs on a value that lands, so this makes the
// same marked promise by hand. Outside `<Loading>` it would hold the shell for
// good, so only a failure in `afterShell` may use it.
const leftToClient = (): NotReadyError => new NotReadyError(Object.assign(new Promise<never>(() => {}), { $clientHole: true }));

// The entries whose head has held the shell. A loader that fails before the
// shell starts the render over with the same entry, so the new render's head
// can throw on its first run because of data the last one waited for.
const heldShell = new WeakSet<DataCacheEntry>();

// Holds the shell while `head` waits for the data of `entry`. A render effect does that on the
// server, adds nothing to the HTML, and takes the hydration id of the client's
// effect. A read left to the client never answers, so it holds nothing. Solid
// stops retrying when what it waits for rejects, but `head` may catch that and
// wait for something else, so the rejection stays out of it. An error from a head
// that never waited fails the render. After a wait the page goes out without the
// head's tags, and the error is logged, since Solid drops one from a later run.
function holdShell(head: () => unknown, entry: DataCacheEntry | undefined): void {
  let waited = entry !== undefined && heldShell.has(entry);
  createRenderEffect(() => {
    try {
      head();
    } catch (error) {
      if (!(error instanceof NotReadyError)) {
        if (!waited) throw error;
        console.error("gosolid: a route's head threw, so the page has none of its tags:", error);
        return;
      }
      const source: unknown = error.source;
      if (typeof source === "object" && source !== null && "$clientHole" in source) return;
      waited = true;
      if (entry !== undefined) heldShell.add(entry);
      throw new NotReadyError(Promise.resolve(source).then(noop, noop));
    }
  }, noop);
}

/** A read that is whatever `read` gives at the time. */
const following = (read: () => DataRead<unknown>): DataRead<unknown> => ({
  data: () => read().data(),
  status: () => read().status(),
  error: () => read().error(),
  retry: () => untrack(read).retry(),
});

// One key as the page reads it. `data()` goes through a memo on both sides,
// so the server's and the client's owner trees line up for hydration. On
// the server, a key `cache.stream` is still loading makes the memo a
// promise: Solid holds the shell for a read outside `<Loading>`, and
// streams the fragment of one inside it when the key lands. A render that
// suspended may start over after that, and finds the value in `values`.
// `status()` waits the same way, since the client hydrates with the settled
// read and nothing would correct what the HTML says. So does `error()` of a
// key that `handles` its own failure. A failure of any other key replaces the
// page: one after the shell keeps the `<Loading>` fallback until the client
// shows it, and otherwise the read renders as still loading.
// `entry` may move on to another one under the same read.
function readKey(entry: Accessor<DataCacheEntry>, key: string, handles: boolean): DataRead<unknown> {
  // Failed before this render began, so the failure's own view is on screen.
  const failed = isServer ? entry().errors.get(key) : undefined;
  const read = (): DataRead<unknown> => entry().client.createDataRead(key);
  const loaded = createMemo((): unknown => {
    const { values, streaming } = entry();
    if (isServer && values.has(key)) return values.get(key);
    if (!isServer || failed !== undefined) return read().data();
    const loading = streaming.get(key);
    return loading === undefined ? read().data() : loading.then(identity, () => undefined);
  });
  if (!isServer) {
    const plain = { ...following(read), data: loaded };
    if (handles || untrack(entry).notFoundContext !== null) return plain;
    // The not-found page's middleware stopped the render after the shell, and
    // `/_data` is asked for its answer. Until then the reads keep the
    // `<Loading>` fallback the server left, instead of rendering without a
    // value. Transparent, since the server has no such memo to share ids with.
    const answered = createMemo(() => (entry().notFoundContext === null && read().status() === "pending" ? new Promise<void>(() => {}) : undefined), { transparent: true });
    const wait = <T>(get: () => T) => (): T => (answered(), get());
    return { ...plain, data: wait(loaded), status: wait(plain.status), error: wait(plain.error) };
  }
  const data = (): unknown => {
    const value = loaded();
    const error = entry().errors.get(key);
    if (!handles && error !== undefined && afterShell.has(error)) throw leftToClient();
    return value;
  };
  return {
    data,
    status: () => {
      data();
      if (entry().values.has(key)) return "success";
      return (handles ? entry().errors.get(key) : failed) ? "error" : read().status();
    },
    error: () => {
      if (!handles) return failed;
      data();
      return entry().errors.get(key);
    },
    retry: () => untrack(read).retry(),
  };
}

/** One data key with a ReadAdapter, as the view shows it now. */
interface AdaptedCall {
  /** The same while the view shows the same call, which keeps the adapter's owner alive. */
  readonly id: string;
  /** The key in the route's data, a layout's as `$layout[i].key`. */
  readonly key: string;
  readonly entry: DataCacheEntry;
  readonly adapter: AnyReadAdapter;
  readonly input: JsonValue;
  /** Whether the component shows the key's failure itself. */
  readonly handles: boolean;
}

/** What the page gets for an adapted key. */
interface AdaptedRead {
  readonly key: string;
  /** Throws what the adapter threw, and suspends while it does. */
  readonly get: () => unknown;
}

function adaptedCalls({ entry, params, search, route }: ViewState, data: Descriptors): AdaptedCall[] {
  if (entry === undefined) return [];
  return Object.entries(data).flatMap(([key, descriptor]) => {
    const adapter = readAdapter(descriptor);
    if (adapter === undefined) return [];
    const input = resolveInput(descriptor, params, search);
    return [{ id: JSON.stringify([key, objectId(adapter), descriptor.capability, input]), key, entry, adapter, input, handles: handlesFailure(route, key, descriptor) }];
  });
}

// Runs one adapter. `call` moves on to the entry of each navigation that keeps
// the call, so the adapter reads the new values through the same `source`. The
// memo holds what the adapter throws, so an error or a suspension reaches only
// the components that read this key.
function adaptRead(call: Accessor<AdaptedCall>): AdaptedRead {
  const { key, adapter, input, handles } = untrack(call);
  const source = readKey(() => call().entry, key, handles);
  // In an object, so Solid doesn't await an adapter's thenable.
  const read = createMemo(() => ({ value: untrack(() => adapter(source, input)) }));
  return { key, get: () => read().value };
}

/** One data key whose capability has a `subscribe` hook, as the view shows it now. */
interface SubscribedCall {
  /** The same while the view shows the same call, which keeps the subscription alive. */
  readonly id: string;
  /** The key in the route's data, a layout's as `$layout[i].key`. */
  readonly key: string;
  readonly subscribe: () => DataRead<unknown> | undefined;
}

// `subscribe` gets the input alone, so what its value depends on besides, such
// as a tenant in the URL, has to be in the id: for a layout's key the layout
// and its folder's params, as in the data cache, and for a page's the path.
function subscribedCalls({ entry, params, search, layouts, folderParams, location }: ViewState, page: Descriptors | undefined, missing: Descriptors | undefined): SubscribedCall[] {
  if (entry === undefined) return [];
  const calls = (data: Descriptors | undefined, name: (key: string) => string, scope: unknown): SubscribedCall[] =>
    Object.entries(data ?? {}).flatMap(([own, descriptor]) => {
      const hooks = getClientCapability(descriptor.capability);
      // A read adapter takes the hook's place.
      if (hooks?.subscribe === undefined || readAdapter(descriptor) !== undefined) return [];
      const input = resolveInput(descriptor, params, search);
      const key = name(own);
      return [{ id: JSON.stringify([key, scope, objectId(hooks), descriptor.capability, input]), key, subscribe: () => hooks.subscribe?.(input) }];
    });
  const path = pathKey(location.pathname);
  return [
    ...layouts.flatMap((layout, level) => calls(layout.route?.data, (key) => layoutKey(level, key), [objectId(layout), folderParams?.[level]])),
    ...calls(page, identity, path),
    ...calls(missing, notFoundKey, path),
  ];
}

/** One `subscribe` in progress. */
interface SubscribedRead {
  readonly key: string;
  /** What the page reads: the subscription, or `sent`, the loader's read, where that shows instead. */
  readonly over: (sent: DataRead<unknown>) => DataRead<unknown>;
  /** Whether that is the subscription, which stays so while it reconnects. */
  readonly live: () => boolean;
}

// Runs one `subscribe`. A key in the server's HTML hydrates with the server's
// value, which its nodes hold, and moves to the live read once hydration
// settles and the live read has an answer. It never moves back.
function subscribeRead(call: Accessor<SubscribedCall>): SubscribedRead {
  const { key, subscribe } = untrack(call);
  // The memo holds what the hook throws, for the readers of the view's data.
  const started = createMemo(() => {
    const live = untrack(subscribe);
    if (live === undefined || !isHydrating()) return { live };
    const hydrated = createHydrated();
    return { live, taken: createMemo<boolean>((before) => before === true || (hydrated() && live.status() !== "pending")) };
  });
  return {
    key,
    live: () => {
      const { live, taken } = started();
      return live !== undefined && taken?.() !== false;
    },
    over: (sent) => {
      const { live, taken } = started();
      if (live === undefined) return sent;
      if (taken === undefined) return live;
      return following(() => (taken() ? live : sent));
    },
  };
}

/** A required key that failed, and the level of `[...layouts, page]` it belongs to. */
interface LoadFailure {
  readonly key: string;
  readonly level: number;
  readonly error: Error;
}

const codeOf = (error: Error): string => (error instanceof DataLoadError ? error.code : "loader_failed");
const isMissing = (failure: LoadFailure): boolean => codeOf(failure.error) === "not_found";

// Whether a failure of `key`, as the route's data names it, stays on its read
// for the component to show, rather than taking over the view: an optional
// key's does, and so do those of the not-found page, as `failureOf` has it.
function handlesFailure(route: ClientRoute | undefined, key: string, descriptor: Descriptors[string] | undefined): boolean {
  return descriptor?.optional === true || key.startsWith(notFoundKey("")) || (route?.id === NOT_FOUND_ROUTE_ID && !key.startsWith("$layout["));
}

// The failure that takes over the view: the outermost level's, then a key that
// found nothing, then the first key by name. Go picks the response status in
// the same order. Layouts below `skip` aren't on screen, so theirs don't
// count, and neither do the not-found page's own keys. Reactive on the client.
function failureOf(state: ViewState, skip: number): LoadFailure | undefined {
  const { entry, layouts, route } = state;
  if (entry === undefined || state.status !== "ready") return undefined;
  const levels = [...layouts.map(dataOf), route?.id === NOT_FOUND_ROUTE_ID ? undefined : pageData(state)];
  for (const [level, data] of levels.entries()) {
    if (level < skip) continue;
    let first: LoadFailure | undefined;
    for (const [name, descriptor] of Object.entries(data ?? {})) {
      if (descriptor.optional === true) continue;
      const key = level < layouts.length ? layoutKey(level, name) : name;
      const error = isServer ? entry.errors.get(key) : entry.client.createDataRead(key).error();
      if (error === undefined) continue;
      const failure: LoadFailure = { key, level, error };
      if (first === undefined || (isMissing(failure) === isMissing(first) ? key < first.key : isMissing(failure))) first = failure;
    }
    if (first !== undefined) return first;
  }
  return undefined;
}

// No route has this key, so its read is pending until the load ends, and fails with it.
const CONTEXT_READ = "$context";

const contextFailure = (entry: DataCacheEntry | undefined, level: number): LoadFailure => ({
  key: CONTEXT_READ,
  level,
  error: entry?.client.createDataRead(CONTEXT_READ).error() ?? new DataLoadError("network_error"),
});

/** What a view shows in place of the level a `LoadFailure` takes over. */
interface FailureView {
  readonly failure: LoadFailure;
  /** The level it replaces, with everything inside. */
  readonly level: number;
  readonly component: unknown;
  /** The not-found route's page, when `component` is its. */
  readonly page?: RouteModule;
}

// Without an app component for it, a failure still says what happened.
const DefaultFailure = (props: { readonly error: unknown }): JSX.Element =>
  renderDynamic({
    component: "p",
    role: "alert",
    get children() {
      return props.error instanceof Error && codeOf(props.error) === "not_found" ? "Not found." : "Something went wrong.";
    },
  });

// The title of a failure no page gives a head for.
const failureTitle = (failure: LoadFailure): string => ({ not_found: "404", forbidden: "403" })[codeOf(failure.error)] ?? "500";

// The error module of each level of `[...layouts, page]`: the nearest one
// whose boundary wraps that level, or undefined. `page` is the page's level.
function boundariesOf(page: number, errors: readonly RouteModule[], at: readonly number[] | undefined): (RouteModule | undefined)[] {
  const out: (RouteModule | undefined)[] = [];
  errors.forEach((error, i) => (out[at?.[i] ?? page] = error));
  return out;
}

// The DataReads behind each level's data, which an adapter may have replaced
// with an interface that has no status or retry. They come from the entry, not
// from what the page reads, since that may suspend. The server has no resets.
const levelSources = new WeakMap<object, readonly DataRead<unknown>[]>();

// Loads every key of the level's data that failed again. `data` is the
// record of reads the router built for the level.
function retryFailed(data: unknown): void {
  const sources = typeof data === "object" && data !== null ? levelSources.get(data) : undefined;
  for (const read of sources ?? []) if (read.status() === "error") read.retry();
}

// A level wrapped in the boundary of its error module. Kept per pair, so a
// view that stays on the route keeps the level mounted.
const boundaries = new WeakMap<object, WeakMap<object, Component<Record<string, unknown>>>>();

/**
 * Whether `error` is the engine running out of stack: a RangeError in
 * quickjs-ng and V8, an InternalError in older QuickJS and SpiderMonkey.
 */
export function isStackOverflow(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /^(Maximum call stack size exceeded|stack overflow|too much recursion)/i.test(error.message) && (error.name === "RangeError" || error.name === "InternalError");
}

// The errors boundaries get in place of a stack overflow, and the overflow.
const hiddenOverflows = new WeakMap<object, unknown>();

/**
 * What a boundary gets for `error` when it is a stack overflow, else
 * undefined. A production build of Solid gives boundaries a generic error in
 * place of the one thrown, which hides the overflow from `withBoundary`. This
 * gives them the same generic error, but one `withBoundary` can recognize.
 */
export function hideStackOverflow(error: unknown): unknown {
  // A boundary rethrew what it got.
  if (error instanceof Error && hiddenOverflows.has(error)) return error;
  if (!isStackOverflow(error)) return undefined;
  const hidden = new Error("Internal Server Error");
  hiddenOverflows.set(hidden, error);
  return hidden;
}

function withBoundary(component: unknown, error: unknown): unknown {
  if (typeof component !== "function" || typeof error !== "function") return component;
  let byError = boundaries.get(component);
  if (byError === undefined) {
    byError = new WeakMap();
    boundaries.set(component, byError);
  }
  let wrapped = byError.get(error);
  if (wrapped === undefined) {
    wrapped = (props) =>
      createComponent(Errored, {
        // On the server a stack overflow is the engine's limit, not the
        // route's error: it fails the render, so Go answers 500 instead of
        // a 200 page showing error.tsx.
        fallback: (err, reset) => {
          const caught = err();
          if (isServer && caught instanceof Error) {
            const overflow = hiddenOverflows.get(caught) ?? caught;
            if (isStackOverflow(overflow)) throw overflow;
          }
          return renderDynamic({
            component: error,
            get error() {
              return err();
            },
            reset: () => {
              retryFailed(props["data"]);
              reset();
            },
            get params() {
              return props["params"];
            },
          });
        },
        get children() {
          return renderDynamic(merge(props, { component }));
        },
      });
    byError.set(error, wrapped);
  }
  return wrapped;
}

/** Renders the route its history points at, inside the route's layouts. */
export function RouterView(props: RouterViewProps): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const router = useRouter() as InternalRouter;
  const given = untrack(() => props.history) ?? router.history;
  if (given === undefined) throw new Error("gosolid[GS509]: <RouterView> needs a history");
  const history: RouterHistory = given;
  const name = untrack(() => props.name) ?? "page";
  // A view inside another one is a secondary view: the root layout around
  // it already rendered in the outer view.
  const nested = useContext(ViewContext) !== null;
  const secondary = nested || name !== "page";
  let navId = 0;
  let current: ViewState;
  let stopHydrate: (() => void) | undefined;
  let letGo: (() => void) | undefined;
  let lateErrors: Parameters<SharedDataCache["seed"]> | undefined;
  const writer = isServer && isHydratable() ? getHydrationWriter() : undefined;

  // Every key of the view's route, its layouts' as `$layout[i].key`.
  const descriptors = (state: ViewState): Descriptors => routeData(pageData(state), state.layouts.map(dataOf));

  const hydrateFrom = (state: ViewState): (() => void) | undefined =>
    state.entry === undefined ? undefined : hydrateEntry(state.entry, descriptors(state), state.params, state.search);

  // Server: sends the client every value of the route's data, once all of
  // them are in, so the client renders from them without asking `/_data`.
  // A streaming render sends keys still loading as a promise that settles
  // when the last one does. A key that failed goes as its code, so the client
  // shows the failure without running the loader again. When a failure takes
  // over the view, the levels it replaces have nothing to wait for.
  function publish(state: ViewState): void {
    const { entry } = state;
    if (writer === undefined || entry === undefined || state.status !== "ready") return;
    // The browser may hydrate a view beside the page without its modules.
    const whole = wholePath(state.location);
    if (secondary && whole !== entry.path) writer.write(pathOfKey(whole), entry.path);
    const shown = failureView(state);
    const inner = state.layouts.slice(0, shown?.level).map(dataOf);
    const data = routeData(shown === undefined ? pageData(state) : undefined, inner);
    const keys = [...Object.keys(data), ...Object.keys(shown?.page?.route?.data ?? {}).map(notFoundKey)];
    const missing = keys.filter((key) => !entry.values.has(key) && !entry.errors.has(key));
    const codes = (failed: Iterable<string>): ErrorCodes =>
      Object.fromEntries([...failed].filter((key) => entry.errors.has(key)).map((key) => [key, errorCode(entry.errors.get(key))]));
    const known = [...entry.errors.keys()];
    const own = missing.filter((key) => handlesFailure(state.route, key, data[key]));
    const handoff = (): Handoff => {
      const { notFoundContext } = entry;
      // Every read of an own key waited for it, so the HTML shows its failure.
      const errors = codes([...known, ...own]);
      const late = codes(missing.filter((key) => !own.includes(key)));
      // The client loads the not-found page before it hydrates, so the page
      // it takes the place of doesn't render without the value meanwhile.
      if (router.notFound !== undefined && Object.values(late).includes("not_found")) writer.write(routeKey(router.notFound.id), true);
      return {
        values: Object.fromEntries(entry.values),
        ...(Object.keys(errors).length > 0 ? { errors } : {}),
        ...(Object.keys(late).length > 0 ? { late } : {}),
        ...(notFoundContext === undefined ? {} : { notFoundContext }),
        ...(router.serverRoutes?.get(pathKey(state.location.pathname))?.clientMetaOnly ? { clientMetaOnly: true } : {}),
      };
    };
    if (missing.length === 0) {
      writer.write(dataKey(entry.path), handoff());
      return;
    }
    const pending = missing.map((key) => entry.streaming.get(key));
    if (!writer.async || !pending.every((promise) => promise !== undefined)) return;
    writer.write(dataKey(entry.path), Promise.allSettled(pending).then(handoff));
  }

  // What `state` shows in place of the page when a required key failed: the
  // not-found page in the key's own level, else the nearest error.tsx at or
  // above it, else a line of text. Undefined while the not-found page's chunk
  // loads. Reactive.
  function failureView(state: ViewState): FailureView | undefined {
    const skip = skippedOf(state);
    // A load that ended without a context leaves no level to render: the
    // failure replaces them all, until a retry brings the context.
    const failure = state.status === "ready" && contextless(state.entry) ? contextFailure(state.entry, skip) : failureOf(state, skip);
    if (failure === undefined) return undefined;
    const { level: failedLevel } = failure;
    if (isMissing(failure)) {
      const own = untrack(() => props.notFound);
      if (own !== undefined) return { failure, level: failedLevel, component: own };
      const page = router.loadNotFound();
      if (page instanceof Promise) return undefined;
      if (page !== undefined) return { failure, level: failedLevel, component: page.default, page };
    }
    for (let at = failedLevel; at >= 0; at--) {
      const error = state.boundaries?.[at];
      if (error !== undefined) return { failure, level: Math.max(at, skip), component: error.default };
    }
    return { failure, level: failedLevel, component: DefaultFailure };
  }

  // How many of the route's outer layouts the view leaves out. A nested
  // view always leaves out the root layout.
  function skippedOf({ layouts, root }: ViewState): number {
    const own = props.skipLayout === true ? layouts.length : Number(props.skipLayout ?? 0);
    return Math.min(Math.max(own, nested && root === true ? 1 : 0), layouts.length);
  }

  // A load of `entry` the middleware stopped: follows the redirect, or shows
  // the status in place of `resolved`'s page. Returns whether the browser is
  // to load a page in full instead, as for a redirect to one that isn't the
  // app's, or for another build, which the cache has started by now.
  function halt(outcome: DataLoadResult, entry: DataCacheEntry, resolved: ViewState): boolean {
    if (outcome.kind === "redirect") return router.redirect(outcome.location, entry.path, history);
    if (outcome.kind === "status") {
      router.onStatus(outcome.status, entry.path);
      commit(stoppedState(resolved, outcome.status));
    }
    return outcome.kind === "skew";
  }

  const contextAt = (entry: DataCacheEntry | undefined, pathname = ""): Context | undefined => router.contextAt(entry, pathname, secondary);

  // Whether the route of `entry` has no middleware context to render with:
  // `/_data` hasn't sent one yet and the server's isn't for it. An empty one breaks a
  // page that reads its own, so nothing of the route mounts until this turns
  // false. Reactive.
  const contextless = (entry: DataCacheEntry | undefined): boolean => entry !== undefined && contextAt(entry) === undefined;

  // The loads of the entry on screen, such as the first one of a page the
  // server didn't render, a retry or a dev server restart, end the way a
  // navigation's would.
  let stopWatch: (() => void) | undefined;
  function watchEntry(entry: DataCacheEntry | undefined): void {
    stopWatch?.();
    stopWatch = entry?.watch((outcome) => {
      if (current.entry === entry) halt(outcome, entry, current);
    });
  }

  // What the browser's address bar has, or is about to: the page's location,
  // whichever view asks. A view beside the page has a path of its own.
  const pageHistory = (): RouterHistory => router.history ?? untrack(() => router.view())?.history ?? history;
  const destination = (): string => hrefOf(pageHistory().location());

  // Whether what the server rendered `entry` with holds for one query alone.
  const oneQuery = (entry: DataCacheEntry | undefined): boolean => isFromServer(entry) && !router.rendered.has(entry?.path ?? "");

  // `shown` is what the view shows until then. The values on screen stay until
  // their new ones arrive when the path is the same, or the load is `quiet`,
  // but a page a status replaced is no longer on screen.
  function resolve(location: HistoryLocation, shown?: ViewState, quiet = false): {
    readonly state: ViewState | Promise<ViewState>;
    readonly entry?: DataCacheEntry | undefined;
    /** Whether the page has the route's HTML, though its modules failed to load. */
    readonly served?: boolean;
  } {
    const found = router.match(location.pathname);
    // An app's own notFound component wins over the not-found route.
    const target = found?.route ?? (untrack(() => props.notFound) === undefined ? router.notFound : undefined);
    if (target === undefined) return { state: bare(location, "not-found") };
    const layouts = target.layouts ?? [];
    const errors = target.errors ?? [];
    const loaded = [...layouts, ...errors, target.page].map((source) => router.load(source));
    let entry: DataCacheEntry | undefined;
    const params = found?.params ?? {};
    const folderParams = router.layoutParams(target, params);
    const pageAt = pageHistory().location();
    const handsOver = !isServer && router.handsOver(pageAt);
    const known = handsOver && !loaded.every(isModule) ? renderedValue(takeHydrationValue<string>(pathOfKey(wholePath(location)))) : undefined;
    const planOf = (modules: readonly (RouteModule | Promise<RouteModule>)[]): DataPlan =>
      plan(target, [...modules.slice(0, layouts.length), ...modules.slice(-1)], folderParams, params, location.pathname, location.search, pageAt.search, known);
    // The not-found route loads its layouts' data too: Go streams it for any path.
    if (found !== undefined || target === router.notFound) {
      const { rendered } = router;
      const { path, ...levels } = planOf(loaded);
      const { fullPath } = levels;
      if (handsOver) {
        // A path the server rendered comes with its data. Views that hydrate
        // on one path share it, whatever else is in their queries.
        const handoff = dataKey(path);
        const taken = renderedValue(takeHydrationValue<Handoff>(handoff)) ?? (isHydrating() && !rendered.has(fullPath) ? rendered.get(handoff) : undefined);
        if (taken !== undefined) {
          const { values, errors: failures, late, notFoundContext, clientMetaOnly } = taken;
          rendered.set(handoff, taken);
          let only: string | undefined;
          // A drawer may still be retrying its import, so its middleware is unknown.
          if (notFoundContext !== undefined || (!clientMetaOnly && loaded.some((module) => !isModule(module) || module.route?.meta))) {
            // Go ran its middleware on the page's whole query, and `/_data` only gets the part in `path`.
            const at = pathnameKey(path);
            only = at + dataSearch(undefined, pageAt.search) === path ? undefined : fullPath;
            rendered.set(`${at}?`, taken).set(fullPath, taken).set(only ?? path, taken);
          }
          router.cache.seed(path, values, failures, notFoundContext, only);
          if (late !== undefined) lateErrors = [path, {}, late, undefined, only];
        }
      }
      // Data and chunks load side by side.
      const keepValues = shown !== undefined && shown.status !== "stopped" && (quiet || shown.entry?.path === path);
      entry = router.cache.acquire(path, { load: !isServer, ...levels, keepValues, shown: shown?.entry, destination });
      fromServer[rendered.has(path) || rendered.has(fullPath) ? "add" : "delete"](entry);
    }
    const build = (modules: readonly RouteModule[]): ViewState => {
      const page = modules.at(-1);
      const layoutModules = modules.slice(0, layouts.length);
      return {
        location,
        status: "ready",
        params,
        search: location.search,
        layouts: layoutModules,
        folderParams,
        root: target.rootLayout,
        ...chainOf(target, layoutModules, page),
        boundaries: boundariesOf(layouts.length, modules.slice(layouts.length, layouts.length + errors.length), target.errorLevels),
        route: target,
        entry,
        page,
      };
    };
    const state = loaded.every(isModule)
      ? build(loaded)
      : Promise.all(loaded.map(async (module) => module)).then((modules) => {
          if (entry !== undefined) adoptLayouts(entry, planOf(modules).layouts);
          return build(modules);
        });
    return { state, entry, served: isHydrating() && unloadedRoutes.has(target) };
  }

  // What the view shows when the middleware stops `resolved` with `status`:
  // the status inside the layouts both routes share, in the same error
  // boundaries. Those layouts keep the data, context, params and query of the
  // route before, so they render as they did. A layout whose folder's params
  // change isn't shared. Only `layoutIds` tell: a guess doesn't unmount one.
  // Neither is one whose required key still waits for what the not-found
  // page's middleware answers: this status was it, so its reads would suspend
  // for good, and the status with them. A subscription that took the key over
  // doesn't wait for the loader, pending or not. Nothing tells whether a
  // ReadAdapter reads the loader's value, so its key counts as waiting even
  // when the adapter ignores that value and the layout could have stayed.
  function stoppedState(resolved: ViewState, status: number): ViewState {
    const { route, stoppedParams = resolved.params } = resolved;
    const own = (params: ViewState["params"]): readonly string[] => (route?.layoutIds === undefined ? [] : router.layoutParams(route, params));
    const before = own(current.params);
    const after = own(stoppedParams);
    const { entry } = current;
    const waits = (i: number): boolean =>
      entry?.notFoundContext === null &&
      i >= skippedOf(current) &&
      Object.entries(current.layouts[i]?.route?.data ?? {}).some(([field, { optional }]) => {
        const key = layoutKey(i, field);
        return optional !== true && entry.client.createDataRead(key).status() === "pending" && subscribed?.().find((read) => read.key === key)?.live() !== true;
      });
    const changed = resolved.layouts.findIndex((layout, i) => current.layouts[i] !== layout || before[i] !== after[i] || untrack(() => waits(i)));
    // Without a context, none of the route before was on screen. Layouts the
    // server rendered for one query don't stay for another.
    const layouts = (oneQuery(entry) && !isFromServer(resolved.entry)) || untrack(() => contextless(entry)) ? [] : resolved.layouts.slice(0, changed < 0 ? undefined : changed);
    const matches = resolved.matches.slice(0, layouts.length);
    return {
      location: resolved.location,
      status: "stopped",
      httpStatus: status,
      params: layouts.length > 0 ? current.params : stoppedParams,
      search: current.search,
      stoppedParams,
      layouts,
      folderParams: current.folderParams ?? [],
      root: resolved.root,
      matches,
      meta: mergeMeta(matches),
      boundaries: current.boundaries?.slice(0, layouts.length) ?? [],
      entry,
    };
  }

  // What lets go of the entry `state` shows. A route's own was acquired for it.
  // A stopped view borrows the entry of the route before for its layouts, and
  // no longer shows that route's page. Undefined there with a cache that can't
  // retain layouts alone.
  function hold({ entry, status, layouts }: ViewState): (() => void) | undefined {
    if (entry === undefined) return undefined;
    return status === "stopped" ? router.cache.retainLayouts?.(entry, layouts.length) : () => router.cache.release(entry);
  }

  function commit(next: ViewState): void {
    let release = letGo;
    letGo = hold(next);
    // The stopped view takes over the hold on the entry it borrows.
    if (letGo === undefined && next.entry !== undefined) [letGo, release] = [release, undefined];
    current = next;
    stopHydrate?.();
    // A hook can throw, which leaves nothing to stop.
    stopHydrate = undefined;
    stopHydrate = hydrateFrom(next);
    watchEntry(next.entry);
    publish(next);
    setState(next);
    // Every navigation acquires its entry, the one on screen too, so the
    // previous hold ends here unless a stopped view took it over.
    release?.();
  }

  // A closed history, such as a query view's without its param, shows nothing and loads nothing.
  const closed = (): boolean => history.closed?.() === true;
  const initial = closed() ? undefined : resolve(history.location());
  // The server renders the fallback for a route without a context and sends
  // nothing about it, so the browser hydrates the fallback and asks `/_data`.
  const waits = untrack(() => contextless(initial?.entry));
  current =
    initial === undefined
      ? bare(history.location(), "closed")
      : waits || initial.state instanceof Promise
        ? { ...bare(history.location(), "loading"), served: !waits && initial.served === true }
        : initial.state;
  const [state, setState] = createSignal<ViewState>(current, { ownedWrite: true });
  const [pending, setPending] = createSignal<HistoryLocation | undefined>(undefined, { ownedWrite: true });
  letGo = hold(current);
  stopHydrate = hydrateFrom(current);
  watchEntry(current.entry);
  publish(current);
  // Only a route in the server's HTML counts: one still loading rendered its fallback.
  if (current.status === "ready" && current.route !== undefined) writer?.write(routeKey(current.route.id), true);
  if (writer !== undefined && router.notFound !== undefined && failureView(current)?.page !== undefined) writer.write(routeKey(router.notFound.id), true);

  // The newest navigation, which the next one ends.
  let attempt: Attempt | undefined;
  // `pending` for the scroll manager, which reads it outside Solid's batches.
  let loading = false;

  function abandon(ending: Attempt): void {
    const { entry } = ending;
    ending.entry = undefined;
    if (entry !== undefined) router.cache.release(entry);
  }

  // `quiet` is a revalidation: it doesn't show as a pending navigation, and
  // the values on screen stay until their new ones arrive. Resolves when the
  // view has all of its data, or moved. One overtaken by a load of the same
  // page, such as another revalidation, resolves with that one.
  function navigate(location: HistoryLocation, started?: ReturnType<typeof resolve>, quiet = false): Promise<void> {
    navId += 1;
    const before = attempt;
    let end = noop;
    const ended = new Promise<void>((done) => (end = done));
    const own: Attempt = { ended, end, quiet };
    attempt = own;
    // A revalidation moves nothing, unless it takes over a move.
    if (!quiet || (before !== undefined && router.trip.joined(before))) router.trip.join(own);
    const run = show(own, location, started, quiet);
    if (before !== undefined) {
      if (quiet || (own.path !== undefined && own.path === before.path)) before.next = run;
      // After `run` acquired its entry, so one they share stays.
      abandon(before);
      router.trip.land(before);
      before.end();
    }
    return run;
  }

  // Follows a move of the history. One back to the page still on screen, after
  // the browser was to load the next one in full, only ends what was loading.
  function follow(location: HistoryLocation): void {
    const shown = current.status !== "loading" && current.status !== "closed" && hrefOf(current.location) === hrefOf(location);
    if (!router.trip.returning() || !shown) {
      // Whoever asked for a revalidation hears that its page load was cancelled.
      navigate(location).catch((error: unknown) => {
        if (!(error instanceof DataLoadError)) throw error;
      });
      return;
    }
    navId += 1;
    const ending = attempt;
    attempt = undefined;
    loading = false;
    setPending(undefined);
    if (ending === undefined) return;
    abandon(ending);
    router.trip.land(ending);
    if (ending.quiet) ending.next = loadCancelled();
    ending.end();
  }

  async function show(own: Attempt, location: HistoryLocation, started: ReturnType<typeof resolve> | undefined, quiet: boolean): Promise<void> {
    const id = navId;
    const overtaken = (): boolean => id !== navId;
    let leaves = false;
    try {
      if (closed()) {
        commit(bare(location, "closed"));
        router.trip.land(own);
        return;
      }
      if (!quiet) {
        loading = true;
        setPending(location);
      }
      const next = started ?? resolve(location, current, quiet);
      const { entry } = next;
      own.entry = entry;
      own.path = entry?.path;
      // Keep watching for a redirect or status while the page chunk loads.
      let late = undefined as DataLoadResult | undefined;
      const answer = async (): Promise<{ readonly resolved: ViewState; readonly stopped: DataLoadResult | undefined } | undefined> => {
        const middleware = entry && (untrack(() => contextless(entry)) ? contextAnswered(entry, () => !overtaken()) : middlewareStopped(entry));
        const chunks = Promise.resolve(next.state).catch(async (error: unknown) => {
          // A deploy replaces the chunks of the build before.
          if (!overtaken() && (late?.kind === "skew" || (await skewed(entry, () => !overtaken())))) return undefined;
          throw error;
        });
        const [resolved, stopped] = await Promise.all([chunks, middleware]);
        if (resolved === undefined) return undefined;
        // The not-found page's chunk, so the page it replaces doesn't show first.
        const failure = stopped === undefined ? untrack(() => failureOf(resolved, skippedOf(resolved))) : undefined;
        if (failure !== undefined && isMissing(failure)) await untrack(() => router.loadNotFound());
        return { resolved, stopped };
      };
      const unwatch = entry?.watch((outcome) => {
        if (outcome.kind !== "superseded") late = outcome.kind === "done" || outcome.kind === "failed" ? undefined : outcome;
      });
      let answered: Awaited<ReturnType<typeof answer>> | void;
      try {
        answered = await Promise.race([answer(), own.ended]);
      } finally {
        unwatch?.();
      }
      if (overtaken()) return await own.next;
      const stopped = answered?.stopped ?? late;
      // Without an answer the browser is loading the page in full. The next navigation lets go of the entry.
      if (answered === undefined) leaves = true;
      else if (stopped !== undefined) {
        // A route the middleware turned away never renders: the view follows a
        // redirect, and a status shows in its place.
        abandon(own);
        leaves = entry !== undefined && halt(stopped, entry, answered.resolved);
      }
      if (answered === undefined || stopped !== undefined) {
        if (!quiet || !leaves || overtaken()) return;
        // The new data comes with the page load, unless the user cancels that.
        await Promise.race([loadCancelled(), own.ended]);
        return await own.next;
      }
      const { resolved } = answered;
      // The view holds the entry from here on.
      own.entry = undefined;
      commit(resolved);
      router.trip.land(own);
      // The page shows from the first answer on; it is pending until the last.
      if (entry !== undefined) await Promise.race([loadEnded(entry), own.ended]);
      if (overtaken()) return await own.next;
    } catch (error) {
      abandon(own);
      throw error;
    } finally {
      router.trip.land(own, leaves);
      if (!overtaken()) {
        loading = false;
        setPending(undefined);
      }
    }
  }

  if (waits ? !isServer : initial?.state instanceof Promise) void navigate(history.location(), initial);

  // The location as the server rendered it, while the view hydrates that HTML
  // and the browser's has a `#hash` or state the server never got. Hydration
  // keeps the server's text, so it only changes once the signal does.
  // createBrowserHistory turns no state into null, which isn't worth a second
  // run of the effects that read the location.
  const { location: actual } = current;
  const served = isHydrating() ? serverLocations.get(history)?.(actual) : undefined;
  const differs = served !== undefined && (served.hash !== actual.hash || actual.state != null);
  const [rendered, setRendered] = createSignal(differs ? served : undefined, { ownedWrite: true });
  const viewLocation = (): HistoryLocation => rendered() ?? state().location;

  // Keys that failed after the server wrote the shell hydrate as the HTML has
  // them, still loading, and fail right after. The browser's location comes in
  // here too: an effect of its own would take a hydration id.
  createEffect(
    () => lateErrors,
    (late) => {
      queueMicrotask(() => {
        setRendered(undefined);
        if (late === undefined) return;
        const { entry } = current;
        // The not-found page's middleware turned the request away too late for
        // the server to say so. `/_data` answers with its redirect or status.
        if (entry?.path === late[0] && entry.notFoundContext === null) entry.client.createDataRead("").retry();
        else router.cache.seed(...late);
      });
    },
  );

  // A path loaded from `/_data` carries its own context. One the server
  // rendered, or one still waiting on its middleware, uses the server's for
  // the path. A stopped view keeps the entry of the route before, whose
  // layouts it shows, so the entry's path comes before the location's.
  const context = (): Context => {
    const { entry, location } = state();
    return contextAt(entry, location.pathname) ?? {};
  };

  const canGoBack = (): boolean => history.canGoBack?.() === true;
  const [backKnown, setBackKnown] = createSignal(canGoBack(), { ownedWrite: true });
  // A server render runs once, so it has nothing to run again.
  const checkBack = (): void => {
    if (!isServer) setBackKnown(canGoBack());
  };

  const view: InternalView = {
    name,
    history,
    location: viewLocation,
    params: () => state().params,
    pending,
    context,
    status: () => state().httpStatus,
    readSearch: (search) => readSearch(state().page?.route?.search, search),
    matches: () => state().matches,
    meta: () => state().meta,
    // A handled redirect can leave the previous state closed while the drawer is open.
    reload: async () => (closed() ? undefined : navigate(history.location(), undefined, true)),
    canGoBack: () => {
      backKnown();
      // The history itself is ahead of the signal until the next flush.
      return canGoBack();
    },
    back: () => {
      const { layouts, page, params, stoppedParams, location } = current;
      const args = { params: stoppedParams ?? params, search: readSearch(page?.route?.search, location.search).value };
      return [...layouts, page].reduceRight<BackDestination | undefined>((found, module) => found ?? backOf(module, args), undefined);
    },
    held: () => [current.entry, attempt?.entry].flatMap((entry) => entry?.path ?? []),
  };
  // The server ran a view's middleware on the page's query. When that changes,
  // a view beside the page lets go of the data, though its own location stays.
  const unlistenPage = pageHistory().listen((update) => {
    // A move of the page alone changes what Back does in a view that shares its entries.
    checkBack();
    router.trip.depart(pageHistory(), update.previous);
    const stale = current.served && !router.handsOver(pageHistory().location());
    if (pageHistory() === history || !(stale || oneQuery(current.entry))) return;
    if (stale) commit(bare(history.location(), "loading"));
    void navigate(history.location());
  });
  const unregister = router.register(view);
  const unlisten = history.listen((update) => {
    checkBack();
    follow(update.location);
  });
  const untrackView = isServer ? noop : trackView(history, () => loading);
  onCleanup(() => {
    navId += 1;
    if (!isServer) setPending(undefined);
    if (attempt !== undefined) {
      abandon(attempt);
      router.trip.land(attempt);
      attempt.end();
    }
    unlisten();
    unlistenPage();
    untrackView();
    unregister();
    stopHydrate?.();
    stopWatch?.();
    letGo?.();
  });

  const skipped = (): number => skippedOf(state());

  // What takes the place of the page, or of a layout, when a required key fails.
  const failed = createMemo(() => failureView(state()));

  // The layouts and page whose components and heads render, outermost first.
  const modules = createMemo((): readonly RouteModule[] => {
    const { layouts, page, status } = state();
    const skip = skipped();
    const shown = failed();
    if (shown !== undefined) return layouts.slice(skip, shown.level);
    if (page === undefined) return status === "stopped" ? layouts.slice(skip) : [];
    return [...layouts.slice(skip), page];
  });

  const search = createMemo(() => readSearch(state().page?.route?.search, state().location.search).value);

  // The keys whose declaration has a ReadAdapter. Keyed by call, so an adapter
  // outlives a navigation that keeps its key and input, and is disposed by
  // one that doesn't.
  const adapted = mapArray(() => {
    const now = state();
    const shown = failed();
    if (shown === undefined) return adaptedCalls(now, descriptors(now));
    const data = routeData(undefined, now.layouts.slice(0, shown.level).map(dataOf));
    const missing = Object.entries(shown.page?.route?.data ?? {}).map(([key, descriptor]) => [notFoundKey(key), descriptor]);
    return adaptedCalls(now, { ...data, ...Object.fromEntries(missing) });
  }, adaptRead, { keyed: (call) => call.id });

  // The keys whose capability has a `subscribe` hook, kept by call like the
  // adapters. The server renders the loader's values and makes none of these
  // owners, so they get a root with an id of its own and take no hydration ids.
  const subscribed = isServer
    ? undefined
    : createRoot(
        () =>
          mapArray(
            () => {
              const now = state();
              return subscribedCalls(now, pageData(now), failed()?.page?.route?.data);
            },
            subscribeRead,
            { keyed: (call) => call.id },
          ),
        { id: `gosolid:subscribe:${name}` },
      );

  // The reads of one level's keys: the page's, or the layout's at `level`.
  const reads = (now: ViewState, data: Descriptors | undefined, at?: number | "missing"): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const { entry } = now;
    if (entry === undefined) return out;
    const sources: DataRead<unknown>[] = [];
    levelSources.set(out, sources);
    for (const [key, descriptor] of Object.entries(data ?? {})) {
      const full = at === "missing" ? notFoundKey(key) : at === undefined ? key : layoutKey(at, key);
      const own = readAdapter(descriptor) === undefined ? undefined : adapted().find((read) => read.key === full);
      const loader = isServer ? undefined : entry.client.createDataRead(full);
      const live = subscribed?.().find((one) => one.key === full);
      // An adapted key has no subscription.
      if (loader !== undefined) sources.push(live?.over(loader) ?? loader);
      if (own !== undefined) {
        Object.defineProperty(out, key, { enumerable: true, get: own.get });
        continue;
      }
      // Made for a subscribed key too, as on the server: skipping one would
      // shift the hydration ids of the reads after it onto each other's values.
      const read = readKey(() => entry, full, handlesFailure(now.route, full, descriptor));
      out[key] = live?.over(read) ?? read;
    }
    return out;
  };

  // One memo for every level, so the owner tree matches between server and client.
  const data = createMemo(() => {
    const now = state();
    return { page: reads(now, pageData(now)), layouts: now.layouts.map((layout, at) => reads(now, layout.route?.data, at)) };
  });

  // A layout reads its own keys; the page, and a status in its place, the page's.
  const levelData = (at: number): Record<string, unknown> | undefined =>
    at < state().layouts.length ? data().layouts[at] : data().page;

  // What the page and its `head` get. `search` is an accessor.
  const pageProps = {
    get params() {
      return state().params;
    },
    get context() {
      return context();
    },
    search,
    get data() {
      return data().page;
    },
  };

  // The not-found page in place of another: the same, with its own search and
  // data, and the context of its own middleware beside the route's.
  const notFoundReads = createMemo(() => reads(state(), failed()?.page?.route?.data, "missing"));
  const notFoundProps = merge(pageProps, {
    get context() {
      return state().entry?.notFoundContext ?? context();
    },
    search: () => readSearch(failed()?.page?.route?.search, state().location.search).value,
    get data() {
      return notFoundReads();
    },
  });

  // Stays the same component from one failure to the next, and keeps its last
  // one while a retry takes it off the screen.
  const FailureLeaf = (): JSX.Element => {
    const shown = createMemo((last?: FailureView) => failed() ?? last);
    return renderDynamic(
      merge(notFoundProps, {
        get component() {
          return shown()?.component;
        },
        get error() {
          return shown()?.failure.error;
        },
        get pathname() {
          return state().location.pathname;
        },
        // Loads the whole path again, the key that failed with it.
        reset: () => state().entry?.client.createDataRead(shown()?.failure.key ?? "").retry(),
      }),
    );
  };

  if (untrack(() => props.head) ?? (!nested && !untrack(() => props.skipLayout))) {
    // null while the first route loads, so the server's tags stay until it
    // renders, and while the history is closed, so the page's stay.
    const head = createMemo((): HeadDescriptor | undefined | null => {
      const now = state();
      if (now.status === "loading" || now.status === "closed") return null;
      const heads = modules().map((module, i) => {
        return headOf(module, { ...pageProps, data: levelData(skipped() + i) });
      });
      const code = now.httpStatus;
      if (code !== undefined) heads.push({ title: String(code) });
      const shown = failed();
      if (shown !== undefined) heads.push(headOf(shown.page, notFoundProps) ?? (shown.page === undefined ? { title: failureTitle(shown.failure) } : undefined));
      return mergeHeads([router.head(), ...heads]);
    });
    if (isServer) {
      // Solid runs this as it writes the shell, doesn't wait for its data, and
      // drops every tag when it throws.
      useHead(() => headTags(head() ?? undefined));
      holdShell(head, current.entry);
    } else {
      createEffect(head, (next) => {
        if (next !== null) applyHead(document, next);
      });
    }
  }

  const statusProps: ViewStatusProps = {
    get status() {
      return state().httpStatus ?? 0;
    },
    get pathname() {
      return state().location.pathname;
    },
  };
  const StatusLeaf = (): JSX.Element => {
    const own = untrack(() => props.status);
    if (own === undefined) {
      return renderDynamic({
        component: "p",
        role: "alert",
        get children() {
          return `The server answered ${statusProps.status}.`;
        },
      });
    }
    // The status is about the new path, so its `useParams()` reads that one's.
    return createComponent(ViewContext, {
      value: { ...view, params: () => state().stoppedParams ?? state().params },
      get children() {
        return createComponent(own, statusProps);
      },
    });
  };

  // The component at each level: the layouts, then the page, or the status
  // in its place. Each level sits in the boundary of its error module, so a
  // crash stays inside the layouts above it. A boundary of a layout the view
  // skips moves down to the first level it renders.
  const components = createMemo((): readonly unknown[] => {
    const now = state();
    const skip = skipped();
    const levels = now.boundaries ?? [];
    const guarded = (component: unknown, i: number): unknown => {
      let error = levels[skip + i];
      if (i === 0) for (let above = skip - 1; error === undefined && above >= 0; above--) error = levels[above];
      return error === undefined ? component : withBoundary(component, error.default);
    };
    const list = modules().map((module, i) => guarded(module.default, i));
    if (now.status === "stopped") return [...list, StatusLeaf];
    const shown = failed();
    if (shown === undefined) return list;
    // An error view that throws goes to the boundary above it, not its own.
    return [...list, isMissing(shown.failure) && shown.component !== levels[shown.level]?.default ? guarded(FailureLeaf, list.length) : FailureLeaf];
  });

  function level(index: number): JSX.Element {
    // The level below is made once while it exists, not on each navigation,
    // so a layout and the page under it stay mounted while the route they
    // render doesn't change, as on a navigation that only changes the query.
    // The layout reading `children` makes it, under its own context.
    const below = createMemo(() => index + 1 < components().length);
    return renderDynamic(
      merge(pageProps, {
        get component() {
          return components()[index];
        },
        get data() {
          return levelData(skipped() + index);
        },
        get children() {
          return below() ? level(index + 1) : undefined;
        },
      }),
    );
  }

  return createComponent(ViewContext, {
    value: view,
    get children() {
      return createComponent(When, {
        get when() {
          const { status } = state();
          return status === "ready" || status === "stopped";
        },
        get fallback() {
          const { status, location, served: kept } = state();
          // While it hydrates, Solid keeps the nodes of a place whose content
          // isn't in the document. The next render then takes them away.
          if (kept) return document.createTextNode("");
          if (status === "not-found" && props.notFound !== undefined) {
            return createComponent(props.notFound, { pathname: location.pathname });
          }
          return status === "loading" ? props.fallback : undefined;
        },
        get children() {
          return level(0);
        },
      });
    },
  });
}

/**
 * Waits until the server's middleware has answered a load: a data frame
 * means it let the request through, and a load that ends without one may
 * have been a redirect or a status. Resolves to the outcome that stopped the
 * request, or undefined when it went through. An entry that already has
 * data, or isn't loading, answers at once.
 */
async function middlewareStopped(entry: DataCacheEntry): Promise<DataLoadResult | undefined> {
  const { result } = entry;
  return result === undefined || entry.values.size > 0 ? undefined : stopOf(await nextAnswer(entry, result));
}

/**
 * `middlewareStopped` for an entry the view can't render without a context.
 * Data alone is no answer: it may be a layout's from another path, or the
 * app's own `cache.seed()`. Starts a load if the entry has none, or if its
 * load was dropped. Gives up once `wanted` is false, as when the view unmounts
 * or moves on.
 */
async function contextAnswered(entry: DataCacheEntry, wanted: () => boolean): Promise<DataLoadResult | undefined> {
  // A load writes signals, which the render that may have called this can't.
  await Promise.resolve();
  let dropped: DataCacheEntry["result"];
  while (wanted() && entry.context() === undefined) {
    if (entry.result === dropped) entry.client.createDataRead(CONTEXT_READ).retry();
    const { result } = entry;
    if (result === undefined) break;
    const outcome = await nextAnswer(entry, result);
    if (outcome?.kind === "superseded") dropped = result;
    else if (outcome !== undefined) return stopOf(outcome);
  }
  return undefined;
}

/**
 * Whether the server runs another build, once a chunk of the route failed to
 * load. The cache starts the full page load if so. Only an answer asked for
 * after the failure tells: the old server may have sent the one in flight.
 * A load that replaces that one, such as a dev server restart's, answers for
 * it. Gives up once `wanted` is false.
 */
async function skewed(entry: DataCacheEntry | undefined, wanted: () => boolean): Promise<boolean> {
  if (isServer || entry === undefined) return false;
  entry.client.createDataRead(CONTEXT_READ).retry();
  let { result } = entry;
  while (result !== undefined) {
    const outcome = await nextAnswer(entry, result);
    if (outcome?.kind !== "superseded" || entry.result === result || !wanted()) return outcome?.kind === "skew";
    ({ result } = entry);
  }
  return false;
}

/** Resolves when `entry` gets a value, or to how the load `result` ended if that comes first. */
function nextAnswer(entry: DataCacheEntry, result: Promise<DataLoadResult>): Promise<DataLoadResult | undefined> {
  return new Promise((resolve) => {
    const stop = entry.listen(() => {
      stop();
      resolve(undefined);
    });
    void result.then((outcome) => {
      stop();
      resolve(outcome);
    });
  });
}

const stopOf = (outcome: DataLoadResult | undefined): DataLoadResult | undefined =>
  outcome?.kind === "redirect" || outcome?.kind === "status" || outcome?.kind === "skew" ? outcome : undefined;

const noop = (): void => undefined;

/** One navigation of a view, or a revalidation. */
interface Attempt {
  /** What it loads. */
  path?: string | undefined;
  /** What it holds in the cache until the view shows it. */
  entry?: DataCacheEntry | undefined;
  /** The one that overtook it, when that loads the page it was to show. */
  next?: Promise<void>;
  /** Whether it is a revalidation. */
  readonly quiet: boolean;
  /** Resolves once another overtook it or the view unmounted. */
  readonly ended: Promise<void>;
  readonly end: () => void;
}

/** Rejects once the user has kept the page that was to load again. */
async function loadCancelled(): Promise<void> {
  await pageStays();
  throw new DataLoadError("network_error", "the page load that was to bring new data was cancelled");
}

/** Waits for the entry's load to end, and for any that a retry replaced it with. */
async function loadEnded(entry: DataCacheEntry): Promise<void> {
  const { result } = entry;
  await result;
  return entry.result === result ? undefined : loadEnded(entry);
}

// Show's overloads leave createComponent on the callback form; the view passes plain children.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const When = Show as unknown as Component<{ readonly when: boolean; readonly fallback: JSX.Element; readonly children: JSX.Element }>;

// Dynamic's props are generic over the component; the router passes its own.
function renderDynamic(props: { readonly component: unknown } & Record<string, unknown>): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, props);
}

// ---------------------------------------------------------------------------
// Navigation.
// ---------------------------------------------------------------------------

/** How `navigate()` moves. */
export interface NavigateOptions {
  /** Swap the current entry instead of adding one. */
  readonly replace?: boolean;
  readonly state?: unknown;
  /** The `<RouterView>` to move, by name. Defaults to the nearest one, else `page`. */
  readonly view?: string;
}

/** Where `navigate()` and `<Link>` go: a route id, or `.` for the path the view shows. */
export type NavigateTo = RouteId | ".";

/**
 * The search a `search` updater gets: the query of the view's URL, with the
 * params the page's schema reads parsed and the rest as strings, or string
 * arrays for a repeated key.
 */
export type CurrentSearch = { readonly [key: string]: unknown };

/**
 * A `search` value, or a function of the view's current search that returns
 * one: `(prev) => ({ ...prev, page: 2 })`. Keys the function sets to
 * undefined, null or `""` are left out of the URL.
 */
export type SearchUpdate<Search> = Search | ((prev: Search & CurrentSearch) => Search);

/**
 * The URL parts of a navigation to `Route`: `HrefOptions`, where `search`
 * may be an updater. For `.`, the view keeps its pathname, and its query too
 * unless `search` is given. The hash is only what `hash` says.
 */
export type NavigateHrefOptions<Route extends NavigateTo> = Route extends RouteId
  ? Omit<HrefOptions<Route>, "search"> & { readonly search?: SearchUpdate<NonNullable<HrefOptions<Route>["search"]>> }
  : { readonly params?: never; readonly search?: SearchUpdate<CurrentSearch>; readonly hash?: string };

/** The rest arguments after `to`: optional unless the route has params. */
export type NavigateArgs<Route extends NavigateTo, Extra = {}> = Route extends RouteId
  ? {} extends RouteParams<Route>
    ? [options?: NavigateHrefOptions<Route> & Extra]
    : [options: NavigateHrefOptions<Route> & Extra]
  : [options?: NavigateHrefOptions<Route> & Extra];

/**
 * Moves a view to a route, or with `.` to new search params on the path it
 * shows: `navigate(".", { search: (prev) => ({ ...prev, page: 2 }), replace: true })`.
 * Resolves to false if a guard blocked it.
 */
export interface Navigate {
  <const Route extends NavigateTo>(route: Route, ...args: NavigateArgs<Route, NavigateOptions>): Promise<boolean>;
  /**
   * Whether the nearest view, else `page`, has a known entry to go back to.
   * False after a direct load or a reload, on the entry that opened a query
   * view, and before the view has mounted. Reactive.
   */
  readonly canGoBack: () => boolean;
  /**
   * Goes back in the nearest view, else `page`. With a known entry before, it
   * is `history.go(-1)`. Without one, it replaces the view's entry with
   * `fallback`, else the page's `route.back`, else the nearest layout's.
   *
   * Resolves to true once it has asked the history to go back, which a guard
   * may still undo: a blocked Back never goes to the fallback. Resolves to
   * false when there is nowhere to go, or a guard blocked the replace.
   */
  readonly back: (fallback?: BackDestination) => Promise<boolean>;
}

/** NavigateHrefOptions without the route typing. */
interface UntypedNavigateOptions extends Omit<UntypedHrefOptions, "search"> {
  readonly search?: UntypedHrefOptions["search"] | ((prev: CurrentSearch) => UntypedHrefOptions["search"]);
}

/** Where `.` and a `search` updater start from. */
interface Here {
  readonly location: HistoryLocation;
  /** The id of the route the view shows. */
  readonly route: string | undefined;
  readonly read: () => { readonly prev: CurrentSearch; readonly raw: ReadSearch["raw"] };
}

// Every view the router knows is a RouterView's InternalView.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const internal = (view: ViewHandle): InternalView => view as InternalView;

// `location` of `view`. `prev` is its query as the page parses it laid over
// the raw one, so params the schema leaves out stay.
const here = (view: ViewHandle, location: HistoryLocation): Here => ({
  location,
  route: view.matches().at(-1)?.id,
  read: () => {
    const { value, raw } = internal(view).readSearch(location.search);
    return { prev: { ...searchObject(location.search), ...(typeof value === "object" && value !== null ? value : {}) }, raw };
  },
});

// What the updater `search` gives for the query of `at`. A value it hands
// back untouched, such as a Date, keeps the text it was parsed from, since the
// schema may read no other spelling. A second read tells whether the updater
// changed it in place. Another route's schema gets the value itself.
function updated(to: string, search: (prev: CurrentSearch) => UntypedHrefOptions["search"], { route, read }: Here): UntypedHrefOptions["search"] {
  const { prev, raw } = read();
  const next = dropEmpty(search(prev));
  if (to !== "." && to !== route) return next;
  let fresh: CurrentSearch | undefined;
  for (const [key, value] of Object.entries(next)) {
    if (value !== prev[key] || !Object.hasOwn(raw, key)) continue;
    fresh ??= read().prev;
    if (value === fresh[key] || (typeof value === "object" && formatSearch({ key: value }) === formatSearch({ key: fresh[key] }))) next[key] = raw[key];
  }
  return next;
}

const dropEmpty = (search: UntypedHrefOptions["search"]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(search ?? {}).filter(([, value]) => value !== undefined && value !== null && value !== ""));

/**
 * The href of a navigation to `to`. `at` is only called for `.` or a `search`
 * updater. Reads only the keys it needs, since `options` may be a component's props.
 */
function targetHref(to: string, options: UntypedNavigateOptions | undefined, at: () => Here): string {
  const search = options?.search;
  const hash = options?.hash;
  if (to !== "." && typeof search !== "function") return buildHref(to, { params: options?.params, search, hash });
  const from = at();
  const next = typeof search === "function" ? updated(to, search, from) : search;
  if (to !== ".") return buildHref(to, { params: options?.params, search: next, hash });
  return from.location.pathname + (next === undefined ? from.location.search : formatSearch(next)) + formatHash(hash);
}

const findView = (router: Router, nearest: ViewHandle | null, name: string | undefined): ViewHandle | undefined =>
  name === undefined ? (nearest ?? router.view()) : router.view(name);

function targetView(router: Router, nearest: ViewHandle | null, name: string | undefined): ViewHandle {
  const view = findView(router, nearest, name);
  if (view === undefined) throw new Error(`gosolid[GS510]: no <RouterView>${name === undefined ? "" : ` named ${name}`} to navigate`);
  return view;
}

function go(view: ViewHandle, to: string, options: NavigateOptions | undefined): Promise<boolean> {
  return options?.replace === true ? view.history.replace(to, options.state) : view.history.push(to, options?.state);
}

/**
 * A typed `navigate(route, { params, search, hash, replace, view })` for the
 * calling component. `.` and a `search` updater start from the history entry
 * the view is at, even one it is still loading. `navigate.back()` goes back in
 * the view, or to a fallback after a direct load.
 */
export function useNavigate(): Navigate {
  const router = useRouter();
  const nearest = useView();
  const canGoBack = (): boolean => {
    const view = findView(router, nearest, undefined);
    return view !== undefined && internal(view).canGoBack();
  };
  const back: Navigate["back"] = async (fallback) => {
    const view = internal(untrack(() => targetView(router, nearest, undefined)));
    const { history } = view;
    if (untrack(() => view.canGoBack())) {
      history.go(-1);
      return true;
    }
    // A closed view has nothing to go back from, and a replace would open it.
    if (history.closed?.() === true) return false;
    const target = fallback ?? untrack(() => view.back());
    if (target === undefined) return false;
    // BackDestination is UntypedNavigateOptions with the route's own keys.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const { to, ...options } = (typeof target === "string" ? { to: target } : target) as UntypedNavigateOptions & { readonly to: string };
    const href = untrack(() => targetHref(to, options, () => here(view, history.location())));
    // The page beside a query view keeps the state of the entry they share.
    return history.replace(href, sharedEntries.has(history) ? history.location().state : undefined);
  };
  const navigate = <const Route extends NavigateTo>(route: Route, ...[options]: NavigateArgs<Route, NavigateOptions>): Promise<boolean> => {
    // NavigateHrefOptions & NavigateOptions is UntypedNavigateOptions with the route's own keys.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const untyped = options as (UntypedNavigateOptions & NavigateOptions) | undefined;
    const view = targetView(router, nearest, untyped?.view);
    const target = (): string => targetHref(route, untyped, () => here(view, view.history.location()));
    // Built from the entry it lands on, after the writes still waiting on a leave listener.
    if (route === ".") return updateHistory(view.history, untyped?.replace === true ? "replace" : "push", () => ({ to: target(), state: untyped?.state }));
    return go(view, target(), untyped);
  };
  return Object.assign(navigate, { canGoBack, back });
}

/**
 * A typed `preload(route, { params, search, hash, mode })` that warms the
 * route's chunks and the data cache every view shares. Resolves once the
 * chunks are in.
 */
export function usePreload(): Preload {
  return useRouter().preload;
}

/** Settings for `useBeforeLeave`. */
export interface UseBeforeLeaveOptions extends BeforeLeaveOptions {
  /** The `<RouterView>` to guard, by name. Defaults to the nearest one, else `page`. */
  readonly view?: string;
}

/**
 * Runs `listener` before the nearest `<RouterView>`, else `page`, leaves its
 * entry, until the calling component unmounts. The navigation goes ahead
 * unless the listener calls `event.preventDefault()`, and it may be async.
 * See `RouterHistory.beforeLeave`. Does nothing during server rendering. A
 * `view` that mounts later in the same render, such as a drawer the layout
 * puts after the page, is guarded once it is in.
 *
 * ```ts
 * useBeforeLeave((event) => {
 *   if (dirty() && !confirm("Discard your changes?")) event.preventDefault();
 * }, { when: dirty });
 * ```
 */
export function useBeforeLeave(listener: BeforeLeaveListener, options?: UseBeforeLeaveOptions): void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const router = useRouter() as InternalRouter;
  const { trip } = router;
  const nearest = useView();
  // The trip the listener agreed to. The browser needn't ask again when that
  // ends in a full page load.
  let agreed: number | undefined;
  const ask: BeforeLeaveListener = (event) => {
    if (trip.returning()) return undefined;
    agreed = undefined;
    let blocked = false;
    const agree = (): undefined => {
      if (!blocked) agreed = trip.next();
    };
    const waiting = listener({
      ...event,
      preventDefault: () => {
        blocked = true;
        return event.preventDefault();
      },
    });
    return waiting instanceof Promise ? waiting.then(agree) : agree();
  };
  const guard: BeforeLeaveOptions = { when: () => !(agreed !== undefined && trip.underWay(agreed)) && (options?.when?.() ?? true) };
  const found = isServer ? undefined : untrack(() => findView(router, nearest, options?.view));
  if (found !== undefined) onCleanup(found.history.beforeLeave(ask, guard));
  // onSettled takes a hydration id, so the server and a hydrating browser
  // call it whether or not the view is there yet.
  if (found === undefined || isHydrating()) {
    onSettled(() => (found === undefined ? targetView(router, nearest, options?.view).history.beforeLeave(ask, guard) : undefined));
  }
}

/** What `useSearchParam` reads. Undefined only when the schema rejects a missing param. */
export type SearchParamValue<Schema extends StandardSchemaV1> = undefined extends StandardSchemaV1.InferInput<Schema>
  ? StandardSchemaV1.InferOutput<Schema>
  : StandardSchemaV1.InferOutput<Schema> | undefined;

/** How a `useSearchParam` setter moves. */
export interface SearchParamOptions {
  /** Add a history entry instead of replacing the current one. */
  readonly push?: boolean;
}

/** Writes one search param. Undefined removes it. Resolves to false if a guard blocked it. */
export type SetSearchParam<Schema extends StandardSchemaV1> = (value: StandardSchemaV1.InferOutput<Schema> | undefined, options?: SearchParamOptions) => Promise<boolean>;

/**
 * Reads and writes the query param `key` of the nearest view (else `page`),
 * parsed with `schema`. A value the schema rejects reads as its default. A
 * write replaces the history entry, through the view's guards, and every
 * reader of the view's URL updates.
 */
export function useSearchParam<const Schema extends StandardSchemaV1>(
  key: string,
  schema: Schema,
): [read: Accessor<SearchParamValue<Schema>>, write: SetSearchParam<Schema>] {
  const router = useRouter();
  const nearest = useView();
  const view = (): ViewHandle => targetView(router, nearest, undefined);
  // parseParam returns what the schema gives, which is SearchParamValue<Schema>.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const read = createMemo(() => parseParam(schema, searchObject(view().location().search)[key]) as SearchParamValue<Schema>);
  const write: SetSearchParam<Schema> = (value, options) => {
    const { history } = view();
    const push = options?.push === true;
    return updateHistory(history, push ? "push" : "replace", () => {
      const { pathname, search, hash, state } = history.location();
      const query = parseQuery(search).filter(([name]) => name !== key);
      appendSearch(query, key, value);
      return { to: pathname + searchFrom(query) + hash, state: push ? undefined : state };
    });
  };
  return [read, write];
}

// ---------------------------------------------------------------------------
// View state hooks.
// ---------------------------------------------------------------------------

// The nearest view, else `page`, looked up when read so a view mounted later counts.
function useTargetView(): () => ViewHandle {
  const router = useRouter();
  const nearest = useView();
  return () => targetView(router, nearest, undefined);
}

/**
 * The location of the nearest `<RouterView>`, else `page`. Reactive. While a
 * page hydrates, `hash` and `state` are empty, as they were on the server.
 */
export function useLocation(): Accessor<HistoryLocation> {
  const view = useTargetView();
  return () => view().location();
}

/**
 * The HTTP status the middleware turned the nearest `<RouterView>`, else
 * `page`, away with, such as 403, or undefined while it shows a route.
 * Reactive.
 */
export function useViewStatus(): Accessor<number | undefined> {
  const view = useTargetView();
  return () => view().status();
}

/**
 * The params the route of the nearest `<RouterView>`, else `page`, matched.
 * While a status shows, layouts that stay keep the params of the route
 * before, and the view's `status` component gets the new path's. Reactive.
 */
export function useParams<T = { readonly [name: string]: string }>(): Accessor<T> {
  const view = useTargetView();
  // The caller names the route's params; the view holds them as strings.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return () => view().params() as T;
}

/**
 * The layouts and page of the route the nearest `<RouterView>`, else `page`,
 * shows, outermost first, each with its own `route.meta`. See
 * `ViewHandle.matches`. Reactive.
 */
export function useRouteMatches(): Accessor<readonly RouteMatchEntry[]> {
  const view = useTargetView();
  return () => view().matches();
}

/**
 * The `route.meta` of the route the nearest `<RouterView>`, else `page`,
 * shows: its layouts' merged outermost first, with the page's on top, the
 * merge routes.json gets. A layout reads the page it wraps this way, as
 * `meta().frame?.title`. Reactive, and the same on the server and in
 * hydration, since both render with the route's modules loaded.
 */
export function useRouteMeta(): Accessor<MetaInput> {
  const view = useTargetView();
  return () => view().meta();
}

/** Whether the nearest view, else `page`, is moving, as `useNavigation()` reports it. */
export interface Navigation {
  /** `loading` until the next route's chunks, middleware and every loader have answered. The page shows from the first loader's answer on. */
  readonly state: Accessor<"idle" | "loading">;
  /** The location being loaded, or undefined when idle. */
  readonly target: Accessor<HistoryLocation | undefined>;
}

/** The navigation state of the nearest `<RouterView>`, else `page`, for progress bars and dimming. */
export function useNavigation(): Navigation {
  const view = useTargetView();
  return {
    state: () => (view().pending() === undefined ? "idle" : "loading"),
    target: () => view().pending(),
  };
}

/** What `useRevalidator()` returns. */
export interface Revalidator {
  /** Loads the data of every view again. See `Router.revalidate`. */
  readonly revalidate: () => Promise<void>;
  /** `loading` while a revalidate this hook started is running. */
  readonly state: Accessor<"idle" | "loading">;
}

/**
 * Reloads the data on screen after a mutation, without a page load:
 * `await fetch("/api/machines", { method: "POST" }); await revalidate();`.
 */
export function useRevalidator(): Revalidator {
  const router = useRouter();
  const [running, setRunning] = createSignal(0, { ownedWrite: true });
  return {
    revalidate: async () => {
      setRunning((n) => n + 1);
      try {
        await router.revalidate();
      } finally {
        setRunning((n) => n - 1);
      }
    },
    state: () => (running() > 0 ? "loading" : "idle"),
  };
}

// ---------------------------------------------------------------------------
// <Link>
// ---------------------------------------------------------------------------

/** How `<Link>` decides it points at the page on screen. */
export interface LinkActiveOptions {
  /**
   * Match the pathname exactly. Defaults to true for `/` and false elsewhere,
   * where `/machines` is active on `/machines/m1` but not on `/machinesx`.
   */
  readonly exact?: boolean;
  /** Also require every query param of the link in the current URL. Defaults to false. */
  readonly includeSearch?: boolean;
}

const trimSlash = (path: string): string => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path);

/** Whether a link to `href` is active on `location`. */
export function isLinkActive(href: string, location: HistoryLocation, options: LinkActiveOptions = {}): boolean {
  const link = resolvePath(href, location.pathname);
  // href() leaves a static segment as its folder is named, and the browser escapes it.
  const to = trimSlash(pathKey(link.pathname));
  const at = trimSlash(pathKey(location.pathname));
  const exact = options.exact ?? to === "/";
  if (to !== at && (exact || !at.startsWith(to === "/" ? to : `${to}/`))) return false;
  if (options.includeSearch !== true) return true;
  const current = new Set(parseQuery(location.search).map((pair) => JSON.stringify(pair)));
  return parseQuery(link.search).every((pair) => current.has(JSON.stringify(pair)));
}

/**
 * Props of `<Link>`: the route, or `.` for the path its view shows, its URL
 * parts, and any `<a>` attribute but `href`.
 */
export type LinkProps<Route extends NavigateTo> = { readonly to: Route } & NavigateHrefOptions<Route> &
  NavigateOptions & {
    /** When to load the route ahead of a click. Defaults to the provider's `defaultPreload`. See `PreloadMode`. */
    readonly preload?: PreloadMode;
    /** Milliseconds of hover or focus before an `intent` or `chunks` preload. Defaults to the provider's `defaultPreloadDelay`. */
    readonly preloadDelay?: number;
    /** Added to `class` while the link is active. */
    readonly activeClass?: string;
    /** Added to `class` while the link isn't active. */
    readonly inactiveClass?: string;
    readonly activeOptions?: LinkActiveOptions;
  } & Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

const linkKeys = [
  "to",
  "params",
  "search",
  "hash",
  "replace",
  "state",
  "view",
  "preload",
  "preloadDelay",
  "activeClass",
  "inactiveClass",
  "activeOptions",
  "class",
  "aria-current",
  "onClick",
  "onPointerEnter",
  "onPointerLeave",
  "onFocus",
  "onBlur",
  "ref",
] as const;

const isFunction = (value: unknown): value is (...args: unknown[]) => unknown => typeof value === "function";

// Calls a user's handler in either of Solid's forms: a function, or `[fn, data]`.
function callHandler(handler: unknown, event: Event): void {
  if (isFunction(handler)) handler(event);
  else if (Array.isArray(handler) && isFunction(handler[0])) handler[0](handler[1], event);
}

interface ClickLike {
  readonly button: number;
  readonly defaultPrevented: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly currentTarget: { getAttribute?(name: string): string | null } | null;
  preventDefault(): void;
}

function ownsClick(event: ClickLike): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false;
  const anchor = event.currentTarget;
  if (anchor?.getAttribute === undefined) return true;
  const target = anchor.getAttribute("target");
  return (target === null || target === "" || target === "_self") && anchor.getAttribute("download") === null;
}

/**
 * An `<a>` to a route. An unmodified left click moves the nearest view (or
 * the one `view` names) through its history instead of loading the page.
 * While that view shows the link's route, the `<a>` gets `aria-current="page"`,
 * `data-active` and `activeClass`; see `LinkActiveOptions`. With `to="."` or
 * a `search` updater, the href follows the location the view shows.
 */
export function Link<const Route extends NavigateTo>(props: LinkProps<Route>): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const router = useRouter() as InternalRouter;
  const nearest = useView();
  // LinkProps is UntypedNavigateOptions & NavigateOptions with the route's own keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const untyped = props as unknown as UntypedNavigateOptions & NavigateOptions & { readonly to: string };
  const target = createMemo(() =>
    targetHref(untyped.to, untyped, () => {
      const view = targetView(router, nearest, props.view);
      return here(view, view.location());
    }),
  );
  const active = createMemo(() => {
    const view = props.view === undefined ? (nearest ?? router.view()) : router.view(props.view);
    // A closed view shows no route, so no link to it is active.
    return view !== undefined && isLinkActive(target(), view.location(), props.activeOptions) && view.history.closed?.() !== true;
  });
  const mode = (): PreloadMode => props.preload ?? router.preloadMode();
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: IntersectionObserver | undefined;
  let anchored: HTMLAnchorElement | undefined;
  // The targets a viewport preload has loaded.
  const shown = new Set<string>();

  const preload = (chunks: boolean): void => {
    if (running) return;
    running = true;
    const done = (): void => {
      running = false;
    };
    // Preloading is best effort; the click loads the route either way.
    router.preloadPath(target(), chunks ? "chunks" : "all").then(done, done);
  };
  const cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const intent = (): void => {
    const now = mode();
    if ((now !== "intent" && now !== "chunks") || timer !== undefined) return;
    const wait = props.preloadDelay ?? router.preloadDelay();
    if (wait <= 0) {
      preload(now === "chunks");
      return;
    }
    timer = setTimeout(() => {
      timer = undefined;
      preload(now === "chunks");
    }, wait);
  };
  const unwatch = (): void => {
    observer?.disconnect();
    observer = undefined;
  };
  // Waits for the link to be in view with a target it hasn't loaded yet. A new
  // observer reports at once, in the next frame, where the link is. So a
  // visible link that gets several targets in one frame loads only the last.
  const watch = (): void => {
    if (anchored === undefined || typeof IntersectionObserver === "undefined") return;
    if (untrack(mode) !== "viewport" || shown.has(untrack(target))) return unwatch();
    if (observer !== undefined) return;
    observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      unwatch();
      const to = untrack(target);
      shown.add(to);
      // Not through `preload`, which drops a target while the one before loads.
      router.preloadPath(to).catch(noop);
    });
    observer.observe(anchored);
  };
  // Transparent and only in the browser, so it takes no hydration id.
  if (!isServer) createEffect(() => (mode() === "viewport" ? target() : undefined), watch, { transparent: true });
  onCleanup(() => {
    cancel();
    unwatch();
  });
  const className = (): JSX.AnchorHTMLAttributes<HTMLAnchorElement>["class"] => {
    const own = props.class;
    const extra = active() ? props.activeClass : props.inactiveClass;
    if (extra === undefined) return own;
    if (own === undefined || own === null || own === "") return extra;
    return typeof own === "string" ? `${own} ${extra}` : [own, extra];
  };
  // Hydration keeps the attributes the server wrote, and Solid then writes
  // only what changes in the browser. Under Go's WithRewrite the server
  // renders another URL than the browser shows, so what differs is put right
  // here. A link the browser creates has no href yet when its ref runs.
  const adopt = (anchor: HTMLAnchorElement): void => {
    const sent = anchor.getAttribute("href");
    if (sent === null) return;
    if (sent !== target()) anchor.setAttribute("href", target());
    const on = active();
    if (anchor.hasAttribute("data-active") === on) return;
    anchor.toggleAttribute("data-active", on);
    if (props["aria-current"] === undefined || props["aria-current"] === null) {
      if (on) anchor.setAttribute("aria-current", "page");
      else anchor.removeAttribute("aria-current");
    }
    // Solid skips class writes on a connected node while it hydrates, so a
    // detached <a> works out what a fresh render would have.
    const fresh = document.createElement("a");
    writeClass(fresh, className());
    const value = fresh.getAttribute("class");
    if (value === null) anchor.removeAttribute("class");
    else anchor.setAttribute("class", value);
  };

  return renderDynamic(
    merge(omit(props, ...linkKeys), {
      component: "a",
      get href() {
        return target();
      },
      get class() {
        return className();
      },
      get "aria-current"() {
        return props["aria-current"] ?? (active() ? "page" : undefined);
      },
      get "data-active"() {
        return active() ? "" : undefined;
      },
      onClick(event: MouseEvent & ClickLike) {
        callHandler(props.onClick, event);
        if (!ownsClick(event)) return;
        event.preventDefault();
        void go(targetView(router, nearest, props.view), target(), untyped);
      },
      onPointerEnter(event: PointerEvent) {
        callHandler(props.onPointerEnter, event);
        intent();
      },
      onPointerLeave(event: PointerEvent) {
        callHandler(props.onPointerLeave, event);
        cancel();
      },
      onFocus(event: FocusEvent) {
        callHandler(props.onFocus, event);
        intent();
      },
      onBlur(event: FocusEvent) {
        callHandler(props.onBlur, event);
        cancel();
      },
      ref(anchor: HTMLAnchorElement) {
        untrack(() => adopt(anchor));
        const own: unknown = props.ref;
        for (const fn of Array.isArray(own) ? own : [own]) if (isFunction(fn)) fn(anchor);
        anchored = anchor;
        watch();
      },
    }),
  );
}
