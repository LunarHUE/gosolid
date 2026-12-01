// The `@lunarhue/solidgo/router` entry: `<RouterProvider>`, `<RouterView>`,
// `<Link>`, `useNavigate()` and `useSearchParam()`.
//
// Written with createComponent instead of JSX, so the published files hold no
// compiled DOM or SSR templates and work under any Solid JSX setup, on the
// client and in server rendering alike. Each view renders its layouts and page
// as an ordinary Solid subtree, so `useContext()` inside a view sees providers
// above the router and those its layouts render.
import { Dynamic, getHydrationWriter, isServer, takeHydrationValue, useHead, type JSX } from "@solidjs/web";
import {
  createComponent,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  isHydratable,
  merge,
  omit,
  onCleanup,
  Show,
  untrack,
  useContext,
  type Accessor,
  type Component,
} from "solid-js";
import { safeParse, type GenericSchema, type InferInput, type InferOutput } from "valibot";
import { createSharedDataCache, type DataCacheEntry, type SharedDataCache } from "./cache.js";
import { getClientCapability } from "./capabilities.js";
import type { DataLoadResult } from "./data-client.js";
import type { HistoryLocation, RouterHistory } from "./history.js";
import { applyHead, headTags, type HeadDescriptor } from "./head.js";
import { appendSearch, buildHref, type HrefArgs, type HrefOptions, type RouteId, type UntypedHrefOptions } from "./href.js";
import type { DataDescriptor, DataRead, JsonValue, ParamRef } from "./index.js";
import { compareSpecificity, compilePattern, matchPattern } from "./match.js";
import { formatQuery, parseQuery, resolvePath } from "./query.js";

export {
  createSharedDataCache,
  type AcquireOptions,
  type DataCacheEntry,
  type SharedDataCache,
  type SharedDataCacheOptions,
} from "./cache.js";
export { MANAGED_ATTR, type HeadDescriptor, type HeadMeta } from "./head.js";

// ---------------------------------------------------------------------------
// Route definitions.
// ---------------------------------------------------------------------------

/** What a route's page or layout file exports, as the router reads it. */
export interface RouteModule {
  /** The page or layout component. */
  readonly default: (props: never) => JSX.Element;
  /** The page's `data` export. */
  readonly data?: { readonly [key: string]: DataDescriptor };
  /** The page's `search` schema. */
  readonly search?: GenericSchema;
  /** The page's `head` export: its title and `<meta>` tags, from the same props as the page. */
  readonly head?: (props: never) => HeadDescriptor;
}

/** A module, or a function that imports it on first use. */
export type RouteModuleSource = RouteModule | (() => Promise<RouteModule>);

/** One route the router can render. */
export interface ClientRoute {
  /** The RouteRegistry id, such as `/machines/[id]`. */
  readonly id: string;
  /** The Go pattern it serves, such as `/machines/{id}`. */
  readonly path: string;
  readonly page: RouteModuleSource;
  /** The layouts around the page, outermost first. */
  readonly layouts?: readonly RouteModuleSource[];
  /** The page's data keys. Defaults to the page module's `data` export. */
  readonly data?: { readonly [key: string]: DataDescriptor };
}

/** The events of Vite's `import.meta.hot` the router listens to. */
export interface HotEvents {
  on(event: "solidgo:server-restarted", listener: () => void): void;
  off?(event: "solidgo:server-restarted", listener: () => void): void;
}

/** A route matched against a pathname. */
export interface RouteMatch {
  readonly route: ClientRoute;
  readonly params: { readonly [name: string]: string };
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
}

/** What `<RouterProvider>` gives the views and links under it. */
export interface Router {
  readonly cache: SharedDataCache;
  /** The middleware context the server rendered with. Reactive. */
  readonly context: Accessor<{ readonly [name: string]: unknown }>;
  /** The route `pathname` matches, if any. */
  match(pathname: string): RouteMatch | undefined;
  /** Loads the route chunks and data of `path` ahead of a navigation. */
  preload(path: string): Promise<void>;
  /** The view called `name`, or the default one: `page`, else the first mounted. */
  view(name?: string): ViewHandle | undefined;
}

const RouterContext = createContext<Router>();
const ViewContext = createContext<ViewHandle | null>(null);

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

/** Props of `<RouterProvider>`. */
export interface RouterProviderProps {
  readonly routes: readonly ClientRoute[];
  /** Shared by every view under the provider. Defaults to a new cache. */
  readonly cache?: SharedDataCache;
  /**
   * The middleware context the server rendered with, which pages and layouts
   * get as `context`. On the client it defaults to the one the server sent.
   */
  readonly context?: { readonly [name: string]: unknown } | undefined;
  /** Pass `import.meta.hot` in dev, so a Go server restart reloads the data on screen. */
  readonly hot?: HotEvents | undefined;
  /** A data load ended with an HTTP status instead of data. */
  readonly onStatus?: (status: number, path: string) => void;
  readonly children?: JSX.Element;
}

// Keys of the values a server render hands the client through Solid's
// hydration channel (getHydrationWriter on the server, takeHydrationValue on
// the client).
const CONTEXT_KEY = "solidgo:context";
const dataKey = (path: string): string => `solidgo:data:${path}`;

type Context = { readonly [name: string]: unknown };

const identity = <T>(value: T): T => value;

const isLoader = (source: RouteModuleSource): source is () => Promise<RouteModule> => typeof source === "function";

/** Provides routes, the shared data cache and navigation to the views and links under it. */
export function RouterProvider(props: RouterProviderProps): JSX.Element {
  const cache = untrack(() => props.cache) ?? createSharedDataCache();
  const routes = untrack(() => props.routes).map((route) => ({ route, pattern: compilePattern(route.path) }));
  routes.sort((a, b) => compareSpecificity(a.pattern, b.pattern));
  const modules = new Map<() => Promise<RouteModule>, Promise<RouteModule>>();
  const views = new Map<string, ViewHandle>();

  // The server sends the context it rendered with; the client adopts it when
  // the app passes none of its own.
  let hydratedContext: Context | undefined;
  if (isServer) {
    const context = untrack(() => props.context);
    if (context !== undefined && isHydratable()) getHydrationWriter()?.write(CONTEXT_KEY, context);
  } else {
    const taken = takeHydrationValue<Context>(CONTEXT_KEY);
    if (taken?.status === "resolved") hydratedContext = taken.value;
  }

  const load = (source: RouteModuleSource): RouteModule | Promise<RouteModule> => {
    if (!isLoader(source)) return source;
    let found = modules.get(source);
    if (found === undefined) {
      found = source();
      // A failed import is tried again on the next navigation.
      found.catch(() => modules.delete(source));
      modules.set(source, found);
    }
    return found;
  };

  const router: InternalRouter = {
    cache,
    context: () => props.context ?? hydratedContext ?? {},
    match(pathname) {
      for (const { route, pattern } of routes) {
        const params = matchPattern(pattern, pathname);
        if (params !== undefined) return { route, params };
      }
      return undefined;
    },
    async preload(path) {
      const { pathname } = resolvePath(path, "/");
      const found = router.match(pathname);
      if (found === undefined) return;
      cache.prefetch(pathname);
      await Promise.all([found.route.page, ...(found.route.layouts ?? [])].map(async (source) => load(source)));
    },
    view(name) {
      if (name !== undefined) return views.get(name);
      return views.get("page") ?? views.values().next().value;
    },
    load,
    onStatus: (status, path) => props.onStatus?.(status, path),
    register(view) {
      views.set(view.name, view);
      return () => {
        if (views.get(view.name) === view) views.delete(view.name);
      };
    },
  };

  const hot = untrack(() => props.hot);
  if (hot !== undefined && !isServer) {
    const restarted = (): void => cache.refresh();
    hot.on("solidgo:server-restarted", restarted);
    onCleanup(() => hot.off?.("solidgo:server-restarted", restarted));
  }

  return createComponent(RouterContext, {
    value: router,
    get children() {
      return props.children;
    },
  });
}

interface InternalRouter extends Router {
  load(source: RouteModuleSource): RouteModule | Promise<RouteModule>;
  onStatus(status: number, path: string): void;
  register(view: ViewHandle): () => void;
}

// ---------------------------------------------------------------------------
// <RouterView>
// ---------------------------------------------------------------------------

/** Props of `<RouterView>`. */
export interface RouterViewProps {
  /** How links and `useNavigate({ view })` name this view. Defaults to `page`. */
  readonly name?: string;
  /** The history the view follows: the browser's, a memory history, or a peek's `?p=` adapter. */
  readonly history: RouterHistory;
  /** Leave the route's layouts out: all of them for true, or the outermost n for a number. */
  readonly skipLayout?: boolean | number;
  /**
   * Whether the page's `head` export sets the document's title and `<meta>`.
   * Defaults to true without `skipLayout`, so a peek leaves the page's head alone.
   */
  readonly head?: boolean;
  /** Shown while the first route's chunks load. */
  readonly fallback?: JSX.Element;
  /** Shown when no route matches. */
  readonly notFound?: Component<{ readonly pathname: string }>;
}

interface ViewState {
  readonly location: HistoryLocation;
  readonly status: "loading" | "ready" | "not-found";
  readonly params: { readonly [name: string]: string };
  readonly layouts: readonly RouteModule[];
  readonly page?: RouteModule;
  readonly route?: ClientRoute;
  readonly entry?: DataCacheEntry;
}

function isParamRef(value: JsonValue | ParamRef): value is ParamRef {
  return typeof value === "object" && value !== null && "$param" in value;
}

function resolveInput(descriptor: DataDescriptor, params: { readonly [name: string]: string }): JsonValue {
  const input: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(descriptor.input)) {
    input[key] = isParamRef(value) ? (params[value.$param] ?? "") : value;
  }
  return input;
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

// Parses `raw` with `schema`. A value the schema rejects falls back to what it
// gives for `empty`, which is its defaults.
function parseWith(schema: GenericSchema, raw: unknown, empty: unknown): unknown {
  const parsed = safeParse(schema, raw);
  if (parsed.success) return parsed.output;
  const defaults = safeParse(schema, empty);
  return defaults.success ? defaults.output : undefined;
}

function parseSearch(schema: GenericSchema | undefined, search: string): unknown {
  const raw = searchObject(search);
  if (schema === undefined) return raw;
  // A bad key keeps the schema's default, and the good ones keep their values.
  const parsed = safeParse(schema, raw);
  if (parsed.success) return parsed.output;
  const good = { ...raw };
  for (const issue of parsed.issues) {
    const key = issue.path?.[0]?.key;
    if (typeof key === "string") delete good[key];
  }
  return parseWith(schema, good, {}) ?? raw;
}

// One key as the page reads it. `data()` goes through a memo on both sides,
// so the server's and the client's owner trees line up for hydration. On
// the server, a key `cache.stream` is still loading makes the memo a
// promise: Solid holds the shell for a read outside `<Loading>`, and
// streams the fragment of one inside it when the key lands.
function readKey(entry: DataCacheEntry, key: string): DataRead<unknown> {
  const read = entry.client.createDataRead(key);
  const data = createMemo((): unknown => {
    if (!isServer || entry.values.has(key)) return read.data();
    const streaming = entry.streaming.get(key);
    return streaming === undefined ? read.data() : streaming.then(identity, () => undefined);
  });
  if (!isServer) return { ...read, data };
  return { ...read, data, status: () => (entry.values.has(key) ? "success" : read.status()) };
}

/** Renders the route its history points at, inside the route's layouts. */
export function RouterView(props: RouterViewProps): JSX.Element {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const router = useRouter() as InternalRouter;
  const history = untrack(() => props.history);
  const name = untrack(() => props.name) ?? "page";
  let navId = 0;
  let current: ViewState;
  let stopHydrate: (() => void) | undefined;
  const writer = isServer && isHydratable() ? getHydrationWriter() : undefined;

  const descriptors = (state: ViewState): { readonly [key: string]: DataDescriptor } =>
    state.route?.data ?? state.page?.data ?? {};

  // Hands each value of a key whose capability has a hydrate hook to the hook, once per entry.
  function hydrateFrom(state: ViewState): (() => void) | undefined {
    const { entry } = state;
    if (entry === undefined) return undefined;
    const calls = Object.entries(descriptors(state)).flatMap(([key, descriptor]) => {
      const hooks = getClientCapability(descriptor.capability);
      return hooks?.hydrate === undefined ? [] : [{ key, hooks, input: resolveInput(descriptor, state.params) }];
    });
    if (calls.length === 0) return undefined;
    const deliver = (key: string, value: JsonValue): void => {
      for (const call of calls) if (call.key === key) call.hooks.hydrate?.(call.input, value);
    };
    for (const [key, value] of entry.values) deliver(key, value);
    return entry.listen(deliver);
  }

  // Server: sends the client every value of the route's data, once all of
  // them are in, so the client renders from them without asking `/_data`.
  // A streaming render sends keys still loading as a promise that settles
  // when the last one lands; a failed key rejects it, and the client loads
  // the path from `/_data` instead.
  function publish(state: ViewState): void {
    const { entry } = state;
    if (writer === undefined || entry === undefined || state.status !== "ready") return;
    const missing = Object.keys(descriptors(state)).filter((key) => !entry.values.has(key));
    if (missing.length === 0) {
      writer.write(dataKey(entry.path), Object.fromEntries(entry.values));
      return;
    }
    const pending = missing.map((key) => entry.streaming.get(key));
    if (!writer.async || !pending.every((promise) => promise !== undefined)) return;
    writer.write(
      dataKey(entry.path),
      Promise.all(pending).then(() => Object.fromEntries(entry.values)),
    );
  }

  function watchResult(id: number, entry: DataCacheEntry, result: Promise<DataLoadResult> | undefined): void {
    void result?.then((outcome) => {
      if (id !== navId) return;
      if (outcome.kind === "redirect") void history.replace(outcome.location);
      else if (outcome.kind === "status") router.onStatus(outcome.status, entry.path);
    });
  }

  function resolve(location: HistoryLocation): {
    readonly state: ViewState | Promise<ViewState>;
    readonly entry?: DataCacheEntry;
  } {
    const found = router.match(location.pathname);
    if (found === undefined) return { state: { location, status: "not-found", params: {}, layouts: [] } };
    if (!isServer) {
      // A path the server rendered comes with its data.
      const taken = takeHydrationValue<{ readonly [key: string]: JsonValue }>(dataKey(location.pathname));
      if (taken?.status === "resolved") router.cache.seed(location.pathname, taken.value);
    }
    // Data and chunks load side by side.
    const entry = router.cache.acquire(location.pathname, { load: !isServer });
    const sources = [...(found.route.layouts ?? []), found.route.page];
    const loaded = sources.map((source) => router.load(source));
    const build = (modules: readonly RouteModule[]): ViewState => {
      const page = modules[modules.length - 1];
      return {
        location,
        status: "ready",
        params: found.params,
        layouts: modules.slice(0, -1),
        route: found.route,
        entry,
        ...(page === undefined ? {} : { page }),
      };
    };
    if (loaded.every((module): module is RouteModule => !(module instanceof Promise))) {
      return { state: build(loaded), entry };
    }
    return { state: Promise.all(loaded.map(async (module) => module)).then(build), entry };
  }

  function commit(next: ViewState, set: (state: ViewState) => void): void {
    const previous = current;
    current = next;
    stopHydrate?.();
    stopHydrate = hydrateFrom(next);
    publish(next);
    set(next);
    if (previous.entry !== undefined) router.cache.release(previous.entry);
  }

  const initial = resolve(history.location());
  current =
    initial.state instanceof Promise
      ? { location: history.location(), status: "loading", params: {}, layouts: [] }
      : initial.state;
  const [state, setState] = createSignal<ViewState>(current, { ownedWrite: true });
  stopHydrate = hydrateFrom(current);
  publish(current);
  if (initial.entry !== undefined) watchResult(navId, initial.entry, initial.entry.result);

  async function navigate(location: HistoryLocation, pending?: ReturnType<typeof resolve>): Promise<void> {
    navId += 1;
    const id = navId;
    const next = pending ?? resolve(location);
    if (next.entry !== undefined) watchResult(id, next.entry, next.entry.result);
    let resolved: ViewState;
    let stopped: boolean;
    try {
      [resolved, stopped] = await Promise.all([next.state, next.entry === undefined ? false : middlewareStopped(next.entry)]);
    } catch (error) {
      if (next.entry !== undefined) router.cache.release(next.entry);
      throw error;
    }
    // A route the middleware turned away never renders: watchResult follows
    // the redirect or reports the status instead.
    if (id !== navId || stopped) {
      if (resolved.entry !== undefined) router.cache.release(resolved.entry);
      return;
    }
    commit(resolved, setState);
  }

  if (initial.state instanceof Promise) void navigate(history.location(), initial);

  const view: ViewHandle = { name, history, location: () => state().location };
  const unregister = router.register(view);
  const unlisten = history.listen((update) => void navigate(update.location));
  onCleanup(() => {
    navId += 1;
    unlisten();
    unregister();
    stopHydrate?.();
    if (current.entry !== undefined) router.cache.release(current.entry);
  });

  const chain = createMemo((): readonly RouteModule[] => {
    const { layouts, page } = state();
    const skip = props.skipLayout === true ? layouts.length : props.skipLayout === false ? 0 : (props.skipLayout ?? 0);
    return page === undefined ? [] : [...layouts.slice(skip), page];
  });

  const search = createMemo(() => parseSearch(state().page?.search, state().location.search));

  const data = createMemo(() => {
    const now = state();
    const reads: Record<string, DataRead<unknown>> = {};
    const { entry } = now;
    if (entry === undefined) return reads;
    for (const [key, descriptor] of Object.entries(descriptors(now))) {
      const hooks = getClientCapability(descriptor.capability);
      const subscribed = hooks?.subscribe === undefined ? undefined : untrack(() => hooks.subscribe?.(resolveInput(descriptor, now.params)));
      reads[key] = subscribed ?? readKey(entry, key);
    }
    return reads;
  });

  // What the page and its `head` get. `search` is an accessor.
  const pageProps = {
    get params() {
      return state().params;
    },
    get context() {
      return router.context();
    },
    search,
    get data() {
      return data();
    },
  };

  if (untrack(() => props.head) ?? !untrack(() => props.skipLayout)) {
    // null while the first route loads, so the server's tags stay until it renders.
    const head = createMemo((): HeadDescriptor | undefined | null => {
      const { status, page } = state();
      if (status === "loading") return null;
      // The props type is the route's own; the router builds them for any route.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return page?.head?.(pageProps as never);
    });
    if (isServer) useHead(() => headTags(head() ?? undefined));
    createEffect(head, (next) => {
      if (next !== null) applyHead(document, next);
    });
  }

  function level(index: number): JSX.Element {
    return renderDynamic(
      merge(pageProps, {
        get component() {
          return chain()[index]?.default;
        },
        get children() {
          return index + 1 < chain().length ? level(index + 1) : undefined;
        },
      }),
    );
  }

  return createComponent(ViewContext, {
    value: view,
    get children() {
      return createComponent(When, {
        get when() {
          return state().status === "ready";
        },
        get fallback() {
          const { status, location } = state();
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
 * have been a redirect or a status. Resolves to whether it stopped the
 * request. An entry that already has data, or isn't loading, answers at once.
 */
function middlewareStopped(entry: DataCacheEntry): Promise<boolean> {
  const { result } = entry;
  if (result === undefined || entry.values.size > 0) return Promise.resolve(false);
  return new Promise((resolve) => {
    const stop = entry.listen(() => {
      stop();
      resolve(false);
    });
    void result.then((outcome) => {
      stop();
      resolve(outcome.kind === "redirect" || outcome.kind === "status" || outcome.kind === "skew");
    });
  });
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

/** Moves a view to a route. Resolves to false if a guard blocked it. */
export type Navigate = <const Route extends RouteId>(route: Route, ...args: HrefArgs<Route, NavigateOptions>) => Promise<boolean>;

function targetView(router: Router, nearest: ViewHandle | null, name: string | undefined): ViewHandle {
  const view = name === undefined ? (nearest ?? router.view()) : router.view(name);
  if (view === undefined) throw new Error(`solidgo: no <RouterView>${name === undefined ? "" : ` named ${name}`} to navigate`);
  return view;
}

function go(view: ViewHandle, to: string, options: NavigateOptions | undefined): Promise<boolean> {
  return options?.replace === true ? view.history.replace(to, options.state) : view.history.push(to, options?.state);
}

/** A typed `navigate(route, { params, search, hash, replace, view })` for the calling component. */
export function useNavigate(): Navigate {
  const router = useRouter();
  const nearest = useView();
  return (route, ...[options]) => {
    // NavigateOptions & HrefOptions is UntypedHrefOptions with the route's own keys.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const untyped = options as (UntypedHrefOptions & NavigateOptions) | undefined;
    return go(targetView(router, nearest, untyped?.view), buildHref(route, untyped), untyped);
  };
}

/** What `useSearchParam` reads. Undefined only when the schema rejects a missing param. */
export type SearchParamValue<Schema extends GenericSchema> = undefined extends InferInput<Schema>
  ? InferOutput<Schema>
  : InferOutput<Schema> | undefined;

/** How a `useSearchParam` setter moves. */
export interface SearchParamOptions {
  /** Add a history entry instead of replacing the current one. */
  readonly push?: boolean;
}

/** Writes one search param. Undefined removes it. Resolves to false if a guard blocked it. */
export type SetSearchParam<Schema extends GenericSchema> = (value: InferOutput<Schema> | undefined, options?: SearchParamOptions) => Promise<boolean>;

/**
 * Reads and writes the query param `key` of the nearest view (else `page`),
 * parsed with `schema`. A value the schema rejects reads as its default. A
 * write replaces the history entry, through the view's guards, and every
 * reader of the view's URL updates.
 */
export function useSearchParam<const Schema extends GenericSchema>(
  key: string,
  schema: Schema,
): [read: Accessor<SearchParamValue<Schema>>, write: SetSearchParam<Schema>] {
  const router = useRouter();
  const nearest = useView();
  const view = (): ViewHandle => targetView(router, nearest, undefined);
  // parseWith returns what the schema gives, which is SearchParamValue<Schema>.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const read = createMemo(() => parseWith(schema, searchObject(view().location().search)[key], undefined) as SearchParamValue<Schema>);
  const write: SetSearchParam<Schema> = (value, options) => {
    const { history } = view();
    const { pathname, search, hash, state } = history.location();
    const query = parseQuery(search).filter(([name]) => name !== key);
    appendSearch(query, key, value);
    const text = formatQuery(query);
    const to = pathname + (text === "" ? "" : `?${text}`) + hash;
    return options?.push === true ? history.push(to) : history.replace(to, state);
  };
  return [read, write];
}

// ---------------------------------------------------------------------------
// <Link>
// ---------------------------------------------------------------------------

/** Props of `<Link>`: the route, its URL parts, and any `<a>` attribute but `href`. */
export type LinkProps<Route extends RouteId> = { readonly to: Route } & HrefOptions<Route> &
  NavigateOptions & {
    /** `intent` loads the route's chunks and data on pointer enter or focus. */
    readonly preload?: "intent" | false;
  } & Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, "href">;

const linkKeys = ["to", "params", "search", "hash", "replace", "state", "view", "preload", "onClick", "onPointerEnter", "onFocus"] as const;

// Calls a user's handler in either of Solid's forms: a function, or `[fn, data]`.
function callHandler(handler: unknown, event: Event): void {
  if (typeof handler === "function") {
    Reflect.apply(handler, undefined, [event]);
  } else if (Array.isArray(handler)) {
    const [fn, data]: unknown[] = handler;
    if (typeof fn === "function") Reflect.apply(fn, undefined, [data, event]);
  }
}

interface ClickLike {
  readonly button: number;
  readonly defaultPrevented: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly currentTarget: unknown;
  preventDefault(): void;
}

function ownsClick(event: ClickLike): boolean {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return false;
  const anchor = event.currentTarget;
  const getAttribute: unknown = typeof anchor === "object" && anchor !== null ? Reflect.get(anchor, "getAttribute") : undefined;
  if (typeof getAttribute !== "function") return true;
  const attr = (name: string): unknown => Reflect.apply(getAttribute, anchor, [name]);
  const target = attr("target");
  return (target === null || target === "" || target === "_self") && attr("download") === null;
}

/**
 * An `<a>` to a route. An unmodified left click moves the nearest view (or
 * the one `view` names) through its history instead of loading the page.
 */
export function Link<const Route extends RouteId>(props: LinkProps<Route>): JSX.Element {
  const router = useRouter();
  const nearest = useView();
  // LinkProps is UntypedHrefOptions & NavigateOptions with the route's own keys.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const untyped = props as unknown as UntypedHrefOptions & NavigateOptions & { readonly to: string };
  const target = createMemo(() => buildHref(untyped.to, untyped));
  let preloaded = false;

  const intent = (): void => {
    if (props.preload !== "intent" || preloaded) return;
    preloaded = true;
    // Preloading is best effort; the click loads the route either way.
    router.preload(target()).then(
      () => {
        preloaded = false;
      },
      () => {
        preloaded = false;
      },
    );
  };

  return renderDynamic(
    merge(omit(props, ...linkKeys), {
      component: "a",
      get href() {
        return target();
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
      onFocus(event: FocusEvent) {
        callHandler(props.onFocus, event);
        intent();
      },
    }),
  );
}
