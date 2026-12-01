// The `@lunarhue/solidgo/router` entry: `<RouterProvider>`, `<RouterView>`,
// `<Link>` and `useNavigate()`.
//
// Written with createComponent instead of JSX, so the published files hold no
// compiled DOM or SSR templates and work under any Solid JSX setup, on the
// client and in server rendering alike. Each view renders its layouts and page
// as an ordinary Solid subtree, so `useContext()` inside a view sees providers
// above the router and those its layouts render.
import { Dynamic, isServer, type JSX } from "@solidjs/web";
import {
  createComponent,
  createContext,
  createMemo,
  createSignal,
  merge,
  omit,
  onCleanup,
  Show,
  untrack,
  useContext,
  type Accessor,
  type Component,
} from "solid-js";
import { safeParse, type GenericSchema } from "valibot";
import { createSharedDataCache, type DataCacheEntry, type SharedDataCache } from "./cache.js";
import { getClientCapability } from "./capabilities.js";
import type { DataLoadResult } from "./data-client.js";
import type { HistoryLocation, RouterHistory } from "./history.js";
import { buildHref, type HrefArgs, type HrefOptions, type RouteId, type UntypedHrefOptions } from "./href.js";
import type { DataDescriptor, DataRead, JsonValue, ParamRef } from "./index.js";
import { compareSpecificity, compilePattern, matchPattern } from "./match.js";

export {
  createSharedDataCache,
  type AcquireOptions,
  type DataCacheEntry,
  type SharedDataCache,
  type SharedDataCacheOptions,
} from "./cache.js";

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
  /** The middleware context the server rendered with, which pages and layouts get as `context`. */
  readonly context?: { readonly [name: string]: unknown };
  /** Pass `import.meta.hot` in dev, so a Go server restart reloads the data on screen. */
  readonly hot?: HotEvents | undefined;
  /** A data load ended with an HTTP status instead of data. */
  readonly onStatus?: (status: number, path: string) => void;
  readonly children?: JSX.Element;
}

const isLoader = (source: RouteModuleSource): source is () => Promise<RouteModule> => typeof source === "function";

/** Provides routes, the shared data cache and navigation to the views and links under it. */
export function RouterProvider(props: RouterProviderProps): JSX.Element {
  const cache = untrack(() => props.cache) ?? createSharedDataCache();
  const routes = untrack(() => props.routes).map((route) => ({ route, pattern: compilePattern(route.path) }));
  routes.sort((a, b) => compareSpecificity(a.pattern, b.pattern));
  const modules = new Map<() => Promise<RouteModule>, Promise<RouteModule>>();
  const views = new Map<string, ViewHandle>();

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
    context: () => props.context ?? {},
    match(pathname) {
      for (const { route, pattern } of routes) {
        const params = matchPattern(pattern, pathname);
        if (params !== undefined) return { route, params };
      }
      return undefined;
    },
    async preload(path) {
      const { pathname } = new URL(path, "http://solidgo.invalid");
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
  for (const [key, value] of new URLSearchParams(search)) {
    const existing = out[key];
    if (existing === undefined) out[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else out[key] = [existing, value];
  }
  return out;
}

function parseSearch(schema: GenericSchema | undefined, search: string): unknown {
  const raw = searchObject(search);
  if (schema === undefined) return raw;
  const parsed = safeParse(schema, raw);
  if (parsed.success) return parsed.output;
  // A bad query string falls back to the schema's defaults.
  const defaults = safeParse(schema, {});
  return defaults.success ? defaults.output : raw;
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
  if (initial.entry !== undefined) watchResult(navId, initial.entry, initial.entry.result);

  async function navigate(location: HistoryLocation, pending?: ReturnType<typeof resolve>): Promise<void> {
    navId += 1;
    const id = navId;
    const next = pending ?? resolve(location);
    if (next.entry !== undefined) watchResult(id, next.entry, next.entry.result);
    let resolved: ViewState;
    try {
      resolved = await next.state;
    } catch (error) {
      if (next.entry !== undefined) router.cache.release(next.entry);
      throw error;
    }
    if (id !== navId) {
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
      reads[key] = subscribed ?? entry.client.createDataRead(key);
    }
    return reads;
  });

  function level(index: number): JSX.Element {
    return renderDynamic({
      get component() {
        return chain()[index]?.default;
      },
      get params() {
        return state().params;
      },
      get context() {
        return router.context();
      },
      get search() {
        return search();
      },
      get data() {
        return data();
      },
      get children() {
        return index + 1 < chain().length ? level(index + 1) : undefined;
      },
    });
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
