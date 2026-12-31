// The `@lunarhue/gosolid/server` entry: what the server bundle needs to
// answer Go's QuickJS runtime. `createServerEntry()` installs `__render`,
// which starts each view's loaders, streams the page with `renderToStream`
// and hands the HTML back to Go. `<Head>` and `<Scripts>` are the pieces a
// root layout's `Document` puts in its own `<html>`.
//
// Written with createComponent instead of JSX, like router.ts.
import { Hydration, isDev, NoHydration, renderToStream, type JSX } from "@solidjs/web";
import type { SerializerPlugin, SerovalNode } from "@solidjs/web/serialization";
import { createComponent, type Component } from "solid-js";
import { createSharedDataCache } from "./cache.js";
import { DocumentContext, el, Head, headAssets, Scripts, type ClientAssets, type DocumentProps, type DocumentState } from "./document.js";
import { createMemoryHistory } from "./history.js";
import type { HeadDescriptor, JsonValue, MiddlewareContextValue } from "./index.js";
import { afterShell, DataLoadError, errorCode } from "./data-client.js";
import { dataSearch, isRecord, KEPT_FALLBACKS_ID, NOT_FOUND_CONTEXT_KEY, notFoundKey, routeData, type Descriptors } from "./internal.js";
import { matchRoutes, NOT_FOUND_ROUTE_ID, notFoundRoute, type TrailingSlash } from "./match.js";
import { pathKey, splitPath } from "./query.js";
import { hideStackOverflow, preloadRoute, RouterProvider, RouterView, type ClientRoute, type RouteModuleSource, type ServerRoute } from "./router.js";
import { applyTrailingSlash } from "./trailing-slash.js";

export { BUILD_ID_META } from "./internal.js";
export { Head, Scripts, type ClientAssets, type DocumentProps, type RouteAssets } from "./document.js";

/** One view Go asks to render. A plain page load has one, named `page`. */
export interface RenderView {
  readonly name: string;
  readonly path: string;
  /** An explicit empty string suppresses request query inheritance. */
  readonly search?: string;
}

/** The route Go matched for one view: its id, or `""` when nothing matched and there is no not-found route, and its params. */
export type RenderRoute = ServerRoute;

/** What Go passes to `__render`. */
export interface RenderRequest {
  readonly nonce?: string;
  /** The request path and query, such as `/machines/m1?tab=logs`. */
  readonly url: string;
  readonly buildId: string;
  readonly views: readonly RenderView[];
  /** The middleware context of each view, in the order of `views`. */
  readonly contexts?: readonly ({ readonly [name: string]: unknown } | null)[] | null;
  /**
   * The route Go matched for each view, in the order of `views`. The
   * render shows that route and loads its data with `__goFetch(view, key)`
   * rather than matching the path again.
   */
  readonly routes?: readonly RenderRoute[] | null | undefined;
  /** The policy of Go's `gosolid.WithTrailingSlash`. Defaults to `redirect`. */
  readonly trailingSlash?: TrailingSlash | undefined;
}

/** The functions Go's QuickJS prelude defines, and `__render`, which the entry adds. */
export interface ServerHost {
  __render?: (req: RenderRequest) => void;
  __hostWrite(chunk: string): void;
  __hostDone(error?: unknown): void;
  /**
   * Loads the data that `views[view]`'s route declares under `key`. Go
   * picks the server function and its input from its own routes.json. A key
   * `$not-found.name` is the not-found page's own, and `$not-found` the
   * middleware context for that page in the view, or null when a middleware
   * stopped the request. A failed loader rejects with an error whose `code`
   * is a DataErrorCode.
   */
  __goFetch(view: number, key: string): Promise<JsonValue>;
}

/** Settings for `createServerEntry`. */
export interface ServerEntryOptions {
  /** The route table, as `virtual:gosolid/routes` exports it. */
  readonly routes: readonly ClientRoute[];
  /** The browser build, as `virtual:gosolid/assets` exports it. */
  readonly assets: ClientAssets;
  /**
   * The exports of the root layout, `src/routes/layout.tsx`. Its
   * `Document`, if it has one, renders the HTML shell: `<html>`, `<head>`
   * with `<Head />`, and `<body>` with its `children`, the app and
   * `<Scripts />`. Without one, the page gets a plain document. The layout's
   * `default` renders inside the page view, as every route's first layout.
   */
  readonly layout?: RootLayoutExports | undefined;
  /**
   * Hydrate the whole document instead of `<div id="app">`. The root
   * layout's `default` then renders `<html>`, `<head>` with `<Head />` and
   * `<body>` with `<Scripts />` itself, `Document` goes unused, and the
   * client entry must pass the same flag to `hydrateApp`. A browser
   * extension that adds nodes to `<body>` or `<head>` can then break
   * hydration, so leave it off unless `<html>` or `<body>` needs reactive
   * attributes.
   */
  readonly unsafeHydrateDocument?: boolean | undefined;
  /**
   * The app's head, outside every route's, such as `{ titleTemplate: "%s | Acme" }`.
   * See `RouterProviderProps.head`. The client entry must pass the same one.
   */
  readonly head?: HeadDescriptor | undefined;
  /** Where the host functions are. Defaults to `globalThis`, which is what QuickJS gives. */
  readonly host?: ServerHost;
}

/** What the server entry reads from the root layout module. */
export interface RootLayoutExports {
  /** The HTML shell. It only runs on the server; the browser build drops it. */
  readonly Document?: Component<DocumentProps> | undefined;
}

function DefaultDocument(props: DocumentProps): JSX.Element {
  return el("html", {
    lang: "en",
    get children() {
      return [
        el("head", {
          get children() {
            return createComponent(Head, {});
          },
        }),
        el("body", {
          get children() {
            return props.children;
          },
        }),
      ];
    },
  });
}

// The pathname, spelled as the router looks it up.
const pathOf = (path: string): string => pathKey(splitPath(path).pathname);
const hasMeta = (source: RouteModuleSource): boolean => typeof source === "object" && Object.keys(source.route?.meta ?? {}).length > 0;
const dataOf = (source: RouteModuleSource | undefined): Descriptors | undefined => (typeof source === "object" ? source.route?.data : undefined);

/** What Solid's renderer asks for when a `lazy()` component renders: the module's chunks, its own first, and its stylesheets. */
interface ModuleAssets {
  readonly js: string[];
  readonly css: string[];
}

/**
 * Finds a `lazy()` module's files for Solid, which links them and tells the
 * browser which chunk to import before it hydrates the component. Files
 * `<Head>` already links for `routes` are left out, since a second link to a
 * stylesheet would change the cascade. The module's own chunk always stays:
 * Solid takes the first one as the module's URL.
 */
function moduleResolver(assets: ClientAssets, routes: readonly string[]): ((path: string) => ModuleAssets | null) | undefined {
  const { modules } = assets;
  if (modules === undefined) return undefined;
  const { css, modulepreload } = headAssets(assets, routes);
  return (path) => {
    const found = modules[path];
    if (found === undefined) return null;
    return {
      js: found.modulepreload.filter((href, index) => index === 0 || !modulepreload.includes(href)),
      css: found.css.filter((href) => !css.includes(href)),
    };
  };
}

// What Solid streams for a `<Loading>` boundary it leaves to the client. Before
// 2.0.5 an empty fragment takes the fallback off the screen at once. Later
// versions keep the fallback but remove the markers around it, and then the
// client can't always tell what to clear. Without either, the fallback and its
// markers stay until `hydrateApp` clears them.
const LEFT_BOUNDARY = /<template id="\w+" e><\/template>|\(e=>\{[^"]*?\}\)\("pl-\w+"\);?/g;

// QuickJS throws null when it has no memory left for an Error, and
// `__hostDone(undefined)` means success. A constant, since there may be no
// memory for a new Error here either.
const NULLISH_ERROR = "the render threw null or undefined; QuickJS throws null when it runs out of memory (quickjs.Limits.MemoryLimitBytes)";
const EMPTY_RENDER = "the render ended without writing a page";

// seroval, Solid's serializer, escapes these three with global regex replaces.
// QuickJS keeps every match until such a replace ends, so a string with a few
// hundred thousand of them runs it out of memory. `replaceAll` with a string
// keeps none. Shorter strings can't hold enough matches to matter.
const REGEX_ESCAPED = /[<\u2028\u2029]/;
const LARGE_STRING_LENGTH = 16_384;

// Every character seroval escapes, spelled as it spells them. The backslash
// goes first, so it doesn't escape the others' backslashes.
const STRING_ESCAPES = [
  ["\\", "\\\\"],
  ['"', '\\"'],
  ["\n", "\\n"],
  ["\r", "\\r"],
  ["\b", "\\b"],
  ["\t", "\\t"],
  ["\f", "\\f"],
  ["<", "\\x3C"],
  ["\u2028", "\\u2028"],
  ["\u2029", "\\u2029"],
] as const;

/** A string `largeStringPlugins` serializes instead of seroval. */
class LargeString {
  constructor(readonly value: string) {}
}

/**
 * Returns a function that swaps the large strings in a value for
 * `LargeString`s. It copies the arrays and plain objects that hold one, since
 * the page renders from the originals. Equal strings get the same box, and an
 * object the same copy each time, so seroval sends each once: Solid serializes
 * a loader's value both for the cache and for the view that reads it.
 */
function largeStringBoxer(): (value: unknown) => unknown {
  const strings = new Map<string, LargeString>();
  const copies = new WeakMap<object, object>();
  const open = new Set<object>();
  const box = (value: unknown): unknown => {
    if (typeof value === "string") {
      if (value.length < LARGE_STRING_LENGTH || !REGEX_ESCAPED.test(value)) return value;
      const large = strings.get(value) ?? new LargeString(value);
      strings.set(value, large);
      return large;
    }
    // Seroval freezes the client's copy of a frozen object, which ours would lose.
    if (typeof value !== "object" || value === null || !Object.isExtensible(value)) return value;
    if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype) return value;
    const known = copies.get(value);
    if (known !== undefined) return known;
    if (open.has(value)) throw new Error("gosolid: cyclic value");
    open.add(value);
    let copy: object | undefined;
    for (const key of Object.keys(value)) {
      const item: unknown = Reflect.get(value, key);
      const boxed = box(item);
      if (boxed === item) continue;
      copy ??= Array.isArray(value) ? value.slice() : { ...value };
      Reflect.set(copy, key, boxed);
    }
    open.delete(value);
    if (copy !== undefined) copies.set(value, copy);
    return copy ?? value;
  };
  return (value) => {
    try {
      return box(value);
    } catch {
      // A cycle or a getter that throws. Seroval handles or reports those.
      open.clear();
      return value;
    }
  };
}

// For the parts of a serializer plugin a render never calls.
function unused(): never {
  throw new Error("gosolid: unreachable serializer plugin call");
}

/**
 * Serializer plugins that write large strings without a regex replace, for one
 * render. The browser gets plain strings, and a page without a large string
 * is the same with or without them.
 */
function largeStringPlugins(): SerializerPlugin[] {
  const box = largeStringBoxer();
  // Seroval offers plugins no strings or arrays, so this boxes them in what the
  // promise around a loader's value resolves to. Seroval subscribes to a promise
  // right after no plugin claims it, and only that one `then` sees the boxes.
  // Claiming the promise instead would add a reference to every page's data.
  const promises: SerializerPlugin = {
    tag: "gosolid/promise",
    test: (value) => {
      if (value instanceof Promise && Object.isExtensible(value) && !Object.hasOwn(value, "then")) {
        const then: Promise<unknown>["then"] = (resolve, reject) => {
          Reflect.deleteProperty(value, "then");
          return value.then(resolve && ((result: unknown) => resolve(box(result))), reject);
        };
        // Not an assignment: QuickJS's frozen Promise.prototype would refuse it.
        // oxlint-disable-next-line unicorn/no-thenable
        void Object.defineProperty(value, "then", { value: then, configurable: true });
      }
      return false;
    },
    parse: { stream: unused },
    serialize: unused,
    deserialize: unused,
  };
  const strings: SerializerPlugin<LargeString, { value: SerovalNode & { readonly source: string } }> = {
    tag: "gosolid/string",
    test: (value) => value instanceof LargeString,
    parse: {
      stream: ({ value }) => ({ value: { t: -1, source: STRING_ESCAPES.reduce((text, [char, escape]) => text.replaceAll(char, escape), value) } }),
    },
    serialize: (node) => `"${node.value.source}"`,
    deserialize: unused,
  };
  return [promises, strings];
}

/**
 * Installs `__render` on the host for Go's QuickJS runtime, and returns it.
 * Each call takes the route Go matched for each view, starts every loader
 * of those routes through `__goFetch(view, key)` side by side, and streams
 * the page: `<!DOCTYPE html>`, then the layout's `Document`, or a plain
 * one, with the app inside `<div id="app">`. The app is a `<RouterView>`
 * inside `<RouterProvider>`, so the root layout renders as the page view's
 * first layout. A loader read outside `<Loading>` or in the page's `head` holds
 * the shell until its value is in; any other streams its fragment later.
 */
export function createServerEntry(options: ServerEntryOptions): (req: RenderRequest) => void {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const host = options.host ?? (globalThis as unknown as ServerHost);
  const Document = options.layout?.Document ?? DefaultDocument;
  const unsafe = options.unsafeHydrateDocument === true;

  const fail = (error: unknown): void => host["__hostDone"](error ?? NULLISH_ERROR);

  async function render(req: RenderRequest): Promise<void> {
    // Before the route modules load, since they may call href().
    applyTrailingSlash(options.routes, req.trailingSlash ?? "redirect");
    const views: readonly RenderView[] = req.views.length > 0 ? req.views : [{ name: "page", path: pathOf(req.url) }];
    // Go matched each view's path. Without its answer, as in a test with
    // no routes.json, match here.
    let routes = options.routes;
    const lookup = (id: string | undefined): ClientRoute | undefined => routes.find((route) => route.id === id);
    const targets = views.map((view, index): ClientRoute | undefined => {
      const id = req.routes?.[index]?.id;
      if (id !== undefined) return lookup(id);
      const path = pathOf(view.path);
      return matchRoutes(routes, path)?.route ?? notFoundRoute(routes);
    });
    for (const target of new Set(targets)) if (target !== undefined) routes = await preloadRoute(routes, target.id);

    // The page's and its layouts' loaders all start at once. Each asks Go
    // for a view's data by key; Go binds the inputs. The cache key is the
    // one the view computes, its path plus the query params the data reads.
    const cache = createSharedDataCache();
    // Until the shell is out, a failed key starts the render over with the
    // failure known, so the shell shows it and Go can still set the status.
    // `pass` tells the current render from those given up. After the shell, the
    // view hands the failure to the client.
    let pass = 0;
    let shellSent = false;
    // From the first late failure on, boundaries left to the client keep their
    // fallbacks, and the page says so once, for `hydrateApp` to clear them.
    let failedLate = false;
    let mark = `<template id="${KEPT_FALLBACKS_ID}"></template>`;
    const keepFallbacks = (chunk: string): string => {
      if (!failedLate) return chunk;
      const kept = mark + chunk.replace(LEFT_BOUNDARY, "");
      mark = "";
      return kept;
    };
    const load = (cacheKey: string, view: number, key: string, required = false): Promise<JsonValue> =>
      new Promise((resolve, reject) => {
        host["__goFetch"](view, key).then(resolve, (error: unknown) => {
          const code = errorCode(error);
          const notFound = required && code === "not_found";
          if (shellSent) {
            // The client shows the not-found page, and needs its context by then.
            const late = new DataLoadError(code);
            afterShell.add(late);
            failedLate ||= required;
            void Promise.resolve(notFound && loadNotFoundContext(cacheKey, view))
              .catch(() => {})
              .then(() => reject(late));
            return;
          }
          // The promise never settles: a render given up must not go on
          // without the value.
          cache.seed(cacheKey, {}, { [key]: code });
          if (notFound) preparing = preparing.then(() => showNotFound(cacheKey, view));
          restart();
        });
      });
    // Runs the middleware the not-found page has beyond the view's, once.
    // Without any, or from a Go server too old to answer, the page gets the
    // view's own context. Null when a middleware stopped the request.
    type NotFoundContext = MiddlewareContextValue | null | undefined;
    const notFoundContexts = new Map<string, Promise<NotFoundContext>>();
    function loadNotFoundContext(cacheKey: string, view: number): Promise<NotFoundContext> {
      const found = notFoundContexts.get(cacheKey) ?? fetchNotFoundContext(cacheKey, view);
      notFoundContexts.set(cacheKey, found);
      return found;
    }
    async function fetchNotFoundContext(cacheKey: string, view: number): Promise<NotFoundContext> {
      const target = notFoundRoute(routes);
      if (target === undefined || targets[view]?.id === target.id) return undefined;
      const loaded = notFoundRoute(await preloadRoute(routes, target.id));
      if (loaded === undefined || ![...(loaded.layouts ?? []), loaded.page].some(hasMeta)) return undefined;
      const answer = await host["__goFetch"](view, NOT_FOUND_CONTEXT_KEY).catch(() => undefined);
      const context = answer === null || isRecord(answer) ? answer : undefined;
      cache.seed(cacheKey, {}, {}, context);
      return context;
    }
    // The not-found page can take the place of a view whose required data
    // finds nothing. Its own data then loads for that view.
    const missing = new Set<string>();
    async function showNotFound(cacheKey: string, view: number): Promise<void> {
      const target = notFoundRoute(routes);
      if (target === undefined || missing.has(cacheKey)) return;
      missing.add(cacheKey);
      routes = await preloadRoute(routes, target.id);
      // Go answers with the middleware's redirect or status when nothing was written.
      if ((await loadNotFoundContext(cacheKey, view)) === null) throw new Error("gosolid: the not-found page's middleware stopped the request");
      const own = dataOf(lookup(target.id)?.page) ?? {};
      cache.stream(cacheKey, Object.fromEntries(Object.keys(own).map((key) => [notFoundKey(key), load(cacheKey, view, notFoundKey(key))])));
    }
    let preparing: Promise<void> = Promise.resolve();
    function restart(): void {
      const mine = (pass += 1);
      preparing
        .then(() => {
          if (mine === pass) start();
        })
        .catch(fail);
    }
    // Each view renders the route Go matched for its path, not one the
    // router finds by matching again.
    const serverRoutes = new Map<string, ServerRoute>();
    // Go runs middleware on the path's route and params, not on the view's own
    // search, so views on one path share a context. A view Go has none for gets
    // an empty one, not the page's.
    const serverContexts = req.contexts ? new Map<string, { readonly [name: string]: unknown }>() : undefined;
    let primaryKey: string | undefined;
    for (const [index, view] of views.entries()) {
      const path = pathOf(view.path);
      const matched = req.routes?.[index];
      if (matched !== undefined) serverRoutes.set(path, matched);
      if (serverContexts && !serverContexts.has(path)) serverContexts.set(path, req.contexts?.[index] ?? {});
      const route = lookup(targets[index]?.id);
      if (route === undefined) continue;
      const search = view.search ?? (path === pathOf(req.url) ? splitPath(req.url).search : "");
      const data = routeData(route.data ?? dataOf(route.page), (route.layouts ?? []).map(dataOf));
      const cacheKey = path + dataSearch(data, search);
      if (index === 0) primaryKey = cacheKey;
      if (cache.has(cacheKey)) continue;
      cache.stream(cacheKey, Object.fromEntries(Object.entries(data).map(([key, { optional }]) => [key, load(cacheKey, index, key, optional !== true)])));
    }

    const primary = targets[0]?.id;
    const app = (): JSX.Element =>
      createComponent(Hydration, {
        get children() {
          return createComponent(RouterProvider, {
            routes,
            cache,
            history: createMemoryHistory([req.url]),
            serverRoutes,
            context: req.contexts?.[0] ?? undefined,
            serverContexts,
            head: options.head,
            get children() {
              return createComponent(RouterView, {});
            },
          });
        },
      });
    // The document stays out of hydration, so the app's hydration ids are
    // its own and match the ones the browser allocates when it hydrates
    // #app, or the whole document with unsafeHydrateDocument.
    function start(): void {
      const mine = pass;
      const doc: DocumentState = {
        nonce: req.nonce,
        buildId: req.buildId,
        assets: options.assets,
        routes: [primary, primaryKey !== undefined && missing.has(primaryKey) ? NOT_FOUND_ROUTE_ID : undefined].filter((id) => id !== undefined),
      };
      const manifest = moduleResolver(options.assets, doc.routes);
      let failure: { readonly error: unknown } | undefined;
      // Solid reports an error once. When a boundary rethrows the one it
      // caught, the render ends with no "failed" report, only this one.
      let reported: { readonly error: unknown } | undefined;
      const stream = renderToStream(() =>
        createComponent(NoHydration, {
          get children() {
            return createComponent(DocumentContext, {
              value: doc,
              get children() {
                if (unsafe) return app();
                return createComponent(Document, {
                  nonce: req.nonce,
                  get children() {
                    return [
                      el("div", {
                        id: "app",
                        get children() {
                          return app();
                        },
                      }),
                      createComponent(Scripts, {}),
                    ];
                  },
                });
              },
            });
          },
        }),
        {
          ...(req.nonce ? { nonce: req.nonce } : {}),
          ...(manifest === undefined ? {} : { manifest }),
          plugins: largeStringPlugins(),
          // A render that fails before the shell ends without writing anything.
          onError: (error, { handling }) => {
            reported = { error };
            if (mine === pass && handling === "failed") failure = reported;
            // Dev builds of Solid hand boundaries the error as it was thrown.
            return handling === "fallback" && !isDev ? hideStackOverflow(error) : undefined;
          },
        },
      );
      stream.pipe({
        write: (chunk) => {
          if (mine !== pass) return;
          // Without a doctype the browser renders in quirks mode. It shares the
          // shell's write: Go sends the status with the first one it accepts,
          // and may refuse the shell for its size.
          const doctype = shellSent ? "" : "<!DOCTYPE html>";
          shellSent = true;
          host["__hostWrite"](doctype + keepFallbacks(chunk));
        },
        end: () => {
          if (mine !== pass) return;
          const failed = failure ?? (shellSent ? undefined : (reported ?? { error: EMPTY_RENDER }));
          if (failed === undefined) host["__hostDone"]();
          else fail(failed.error);
        },
      });
    }
    start();
  }

  return (host["__render"] = (req) => void render(req).catch(fail));
}
