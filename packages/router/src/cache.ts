// The data cache every `<RouterView>` under one `<RouterProvider>` shares.
// It keeps one DataClient per pathname, so two views on the same path read the
// same slots, and a peek promoted to the page renders from what the peek
// already loaded instead of asking `/_data` again.
//
// A view holds the entry for its path while it shows it. An entry nobody holds
// stays fresh for `ttl` milliseconds after it was loaded or released, which is
// what preloading and peek promotion live on.
//
// Layout data outlives the entry that loaded it. Each layout's values are
// kept by the params in the layout's folder and the capabilities and inputs
// its keys call, so a route under the same layout with the same params and
// inputs starts with them, and its `/_data` load skips that level. They stay
// while a held entry shows the layout, and for `ttl` after; a revalidation or
// a refresh drops them.
//
// A view the middleware stopped still shows layouts of the page before, but
// not the page. It keeps those layouts with `retainLayouts` and lets go of the
// entry, so the page's own data goes stale `ttl` after it left the screen.
//
// Every load of an entry goes through the cache, a DataRead's retry too, so
// the views that show it learn how each one ended through `watch`.
//
// A load nobody holds is a preload, and stays quiet: its redirect, status and
// version skew skip the client's `onRedirect`, `onStatus` and `onVersionSkew`,
// so hovering a link the middleware turns away never moves the page. The
// entry is dropped instead, and the navigation that follows asks again.
import { isServer } from "@solidjs/web";
import { createReloadableDataClient, DataLoadError, errorCode, hardNavigate, type DataClient, type DataClientOptions, type DataLoadResult, type ReloadableDataClient } from "./data-client.js";
import type { DataErrorCode, DataRead, JsonValue, MiddlewareContextValue } from "./index.js";
import { layoutKey, type LayoutData } from "./internal.js";
import { pathKey } from "./query.js";

/** One pathname's data. */
export interface DataCacheEntry {
  readonly path: string;
  readonly client: DataClient;
  /** The last load, or undefined when the entry was seeded or never loaded. */
  readonly result: Promise<DataLoadResult> | undefined;
  /**
   * The middleware context the path's last load got past the middleware
   * with, or undefined when it was only seeded or hasn't got that far.
   * Reactive. Each entry has its own, so views on different paths each see
   * the context of the path they show.
   */
  context(): MiddlewareContextValue | undefined;
  /** Every value a data frame or seed delivered, by key. */
  readonly values: ReadonlyMap<string, JsonValue>;
  /**
   * The keys `stream` is still waiting on, by key. Each promise settles
   * after its value is in `values`, or rejects if the loader failed.
   */
  readonly streaming: ReadonlyMap<string, Promise<JsonValue>>;
  /** The keys a server render knows failed, by key: those `seed` gave, and those `stream` saw reject. */
  readonly errors: ReadonlyMap<string, DataLoadError>;
  /** Calls `fn` for each value delivered from now on. Returns a function that stops it. */
  listen(fn: (key: string, value: JsonValue) => void): () => void;
  /**
   * Calls `fn` with how each load of the entry ends from now on, whether a
   * navigation, a DataRead's `retry()` or a dev server restart started it.
   * Returns a function that stops it.
   */
  watch(fn: (outcome: DataLoadResult) => void): () => void;
}

/** Settings for createSharedDataCache. */
export interface SharedDataCacheOptions extends Omit<DataClientOptions, "onData" | "onContext"> {
  /** How long an entry nobody holds stays fresh, in milliseconds. Defaults to 10 seconds. */
  readonly ttl?: number;
  /** The clock. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/** How `acquire` and `prefetch` treat a path the cache doesn't have fresh. */
export interface AcquireOptions {
  /** Load it from `/_data`. Defaults to true; server rendering passes false and reads seeds only. */
  readonly load?: boolean;
  /**
   * The data of each layout of the path's route, by level, or undefined for a
   * layout without data. A level whose values the cache has is seeded and
   * not loaded again.
   */
  readonly layouts?: readonly (LayoutData | undefined)[] | undefined;
  /**
   * When `path` was invalidated while held, start the new entry's reads with
   * the values of the old one. Each stays until the load answers its key.
   */
  readonly keepValues?: boolean;
  /**
   * The entry on screen. A layout it shares with `path` whose data has to load
   * again keeps its values until the load answers their keys.
   */
  readonly shown?: DataCacheEntry | undefined;
}

/**
 * Data shared by the views of one router. A path may come raw or percent-encoded:
 * `/orgs/café` and `/orgs/caf%C3%A9` are one entry, whose `path` is the encoded form.
 */
export interface SharedDataCache {
  /** The entry for `path`, loading it unless a fresh one is cached. Hold it until `release`. */
  acquire(path: string, options?: AcquireOptions): DataCacheEntry;
  /** Lets go of an entry from `acquire`. It stays fresh for `ttl`. */
  release(entry: DataCacheEntry): void;
  /**
   * Keeps the data of the outermost `levels` layouts of a held entry fresh,
   * without keeping its page fresh. Returns a function that lets go of them.
   * Optional: with a cache that lacks it, a view the middleware stopped keeps
   * its hold on the whole entry until it shows something else.
   */
  retainLayouts?(entry: DataCacheEntry, levels: number): () => void;
  /**
   * Loads `path` unless a fresh entry has it, without holding it. Until a view
   * acquires the entry, a redirect, status or version skew calls no handler
   * and drops it.
   */
  prefetch(path: string, options?: Pick<AcquireOptions, "layouts">): DataCacheEntry;
  /** Fills `path` with values the server already rendered, and the codes of the keys that failed there. No request is made. */
  seed(path: string, values: { readonly [key: string]: JsonValue }, errors?: { readonly [key: string]: DataErrorCode }): void;
  /**
   * Fills `path` with values still on their way, as a server render does
   * with the loaders it started: each key is seeded when its promise
   * resolves. A rejected key goes in the entry's `errors`, and its read
   * stays pending. No request is made.
   */
  stream(path: string, values: { readonly [key: string]: PromiseLike<JsonValue> }): void;
  /** Whether `path` has a fresh entry. */
  has(path: string): boolean;
  /** Loads every held entry again and drops the rest, and all layout data, as after a server restart. */
  refresh(): void;
  /**
   * Drops `path`, with any query, or every entry nobody holds, and all layout
   * data. A held `path` is loaded afresh on its next acquire.
   */
  invalidate(path?: string): void;
}

interface Entry extends DataCacheEntry {
  readonly client: ReloadableDataClient;
  result: Promise<DataLoadResult> | undefined;
  readonly values: Map<string, JsonValue>;
  readonly streaming: Map<string, Promise<JsonValue>>;
  readonly errors: Map<string, DataLoadError>;
  readonly listeners: Set<(key: string, value: JsonValue) => void>;
  readonly watchers: Set<(outcome: DataLoadResult) => void>;
  refs: number;
  /** When an entry nobody holds goes stale. */
  expiresAt: number;
  /** False after a load that didn't end in data, so the next visit asks again. */
  reusable: boolean;
  layouts?: readonly (LayoutData | undefined)[] | undefined;
  /** The `generation` its load started in. */
  generation: number;
}

/** The outermost layouts of an entry, on screen without its page. */
interface LayoutHold {
  readonly entry: Entry;
  readonly levels: number;
}

/** The values of one layout's data, shared by every entry under it. */
interface LayoutValues {
  readonly values: Map<string, JsonValue>;
  expiresAt: number;
}

function subscribe<T>(set: Set<T>, fn: T): () => void {
  set.add(fn);
  return () => set.delete(fn);
}

/** Creates the cache to pass to `<RouterProvider cache={...}>`. */
export function createSharedDataCache(options: SharedDataCacheOptions = {}): SharedDataCache {
  const { ttl = 10_000, now = Date.now, onRedirect, onStatus, onVersionSkew = hardNavigate, ...clientOptions } = options;
  const entries = new Map<string, Entry>();
  const layouts = new Map<string, LayoutValues>();
  const holds = new Set<LayoutHold>();

  const retained = (entry: Entry): boolean => [...holds].some((hold) => hold.entry === entry);
  // Whether a view shows any of the entry, so its loads aren't quiet preloads.
  const held = (entry: Entry): boolean => entry.refs > 0 || retained(entry);

  // Every entry this cache made, those it dropped too: a view may still show one.
  const made = new WeakSet<DataCacheEntry>();
  const isEntry = (entry: DataCacheEntry | undefined): entry is Entry => entry !== undefined && made.has(entry);
  // Counts invalidations. A load from before one may still end on a held entry,
  // and its layout values are too old for the routes after it.
  let generation = 0;

  // Keeps a value of one of the entry's layout keys for the routes after it.
  function keep(entry: Entry, key: string, value: JsonValue): void {
    if (entry.generation !== generation) return;
    const match = /^\$layout\[(\d+)\]\.(.+)$/s.exec(key);
    const layout = match === null ? undefined : entry.layouts?.[Number(match[1])];
    if (match?.[2] === undefined || layout === undefined) return;
    let found = layouts.get(layout.id);
    if (found === undefined) layouts.set(layout.id, (found = { values: new Map(), expiresAt: 0 }));
    found.values.set(match[2], value);
    found.expiresAt = now() + ttl;
  }

  function deliver(entry: Entry, key: string, value: JsonValue): void {
    entry.values.set(key, value);
    keep(entry, key, value);
    for (const listener of entry.listeners) listener(key, value);
  }

  // The layout data a held entry shows stays fresh.
  function freshLayout(layout: LayoutData): LayoutValues | undefined {
    const found = layouts.get(layout.id);
    if (found === undefined || !layout.keys.every((key) => found.values.has(key))) return undefined;
    if (now() < found.expiresAt) return found;
    const shows = (levels: Entry["layouts"]): boolean => levels?.some((shown) => shown?.id === layout.id) ?? false;
    for (const entry of entries.values()) if (entry.refs > 0 && shows(entry.layouts)) return found;
    for (const { entry, levels } of holds) if (shows(entry.layouts?.slice(0, levels))) return found;
    return undefined;
  }

  function adopt(entry: Entry, levels: readonly (LayoutData | undefined)[] | undefined): void {
    if (levels === undefined || entry.layouts !== undefined) return;
    entry.layouts = levels;
    for (const [key, value] of entry.values) keep(entry, key, value);
  }

  function create(given: string): Entry {
    const path = pathKey(given);
    const client = createReloadableDataClient({
      ...clientOptions,
      onData: (key, value) => deliver(entry, key, value),
      onRedirect: (location) => {
        if (held(entry)) onRedirect?.(location);
      },
      onStatus: (status) => {
        if (held(entry)) onStatus?.(status);
      },
      onVersionSkew: (targetPath, buildId) => {
        if (held(entry)) onVersionSkew(targetPath, buildId);
      },
    });
    const entry: Entry = {
      path,
      result: undefined,
      values: new Map(),
      streaming: new Map(),
      errors: new Map(),
      listeners: new Set(),
      watchers: new Set(),
      refs: 0,
      expiresAt: now() + ttl,
      reusable: true,
      generation,
      // A retry loads the entry through the cache, so its watchers see a
      // redirect or status the retry ends in.
      client: { ...client, createDataRead: <T>(key: string): DataRead<T> => ({ ...client.createDataRead<T>(key), retry: () => load(entry, { key }) }) },
      context: () => client.context(),
      listen: (fn) => subscribe(entry.listeners, fn),
      watch: (fn) => subscribe(entry.watchers, fn),
    };
    entries.set(path, entry);
    made.add(entry);
    return entry;
  }

  function load(entry: Entry, reloadOptions?: Parameters<ReloadableDataClient["reload"]>[1]): void {
    entry.generation = generation;
    const result = entry.client.reload(entry.path, reloadOptions);
    entry.result = result;
    void result.then((outcome) => {
      // A copy: a watcher that re-subscribes would otherwise run forever.
      for (const fn of Array.from(entry.watchers)) fn(outcome);
      if (entry.result !== result || outcome.kind === "done" || outcome.kind === "superseded") return;
      entry.reusable = false;
      if (!held(entry) && entries.get(entry.path) === entry) entries.delete(entry.path);
    });
  }

  function fresh(entry: Entry | undefined): boolean {
    return entry !== undefined && entry.reusable && (entry.refs > 0 || now() < entry.expiresAt);
  }

  function drop(entry: Entry): void {
    entry.client.abort();
    entry.listeners.clear();
    for (const hold of holds) if (hold.entry === entry) holds.delete(hold);
    if (entries.get(entry.path) === entry) entries.delete(entry.path);
  }

  // Starts the reads of the layouts `from` and `to` share with the values of `from`.
  function keepLayouts(from: Entry, to: Entry, levels: AcquireOptions["layouts"]): void {
    levels?.forEach((layout, level) => {
      const at = layout === undefined ? -1 : (from.layouts?.findIndex((other) => other?.id === layout.id) ?? -1);
      if (at < 0) return;
      const prefix = layoutKey(at, "");
      from.client.copyTo(to.client, (key) => (key.startsWith(prefix) ? layoutKey(level, key.slice(prefix.length)) : undefined));
    });
  }

  function get(path: string, { load: shouldLoad = true, layouts: levels, keepValues = false, shown }: AcquireOptions): Entry {
    const found = entries.get(pathKey(path));
    const old = keepValues ? found?.client : undefined;
    if (found !== undefined && fresh(found)) {
      adopt(found, levels);
      return found;
    }
    // An entry whose layouts are on screen only makes way for the new one: a
    // layout value still loading has to arrive.
    if (found !== undefined && !(found.reusable && retained(found))) drop(found);
    const entry = create(path);
    // Only the reads get them: `values` and the layouts' data wait for the load.
    old?.copyTo(entry.client);
    if (isEntry(shown)) keepLayouts(shown, entry, levels);
    // Layout data in hand seeds the reads, and its levels aren't loaded again.
    const skip: number[] = [];
    levels?.forEach((layout, level) => {
      const values = layout === undefined ? undefined : freshLayout(layout);
      if (values === undefined) return;
      for (const [key, value] of values.values) entry.client.seed(layoutKey(level, key), value);
      skip.push(level);
    });
    adopt(entry, levels);
    if (shouldLoad) load(entry, { skip });
    return entry;
  }

  // The outermost `levels` layouts of the entry left the screen, or all of them.
  function expireLayouts(entry: Entry, levels?: number): void {
    for (const layout of entry.layouts?.slice(0, levels) ?? []) {
      const found = layout === undefined ? undefined : layouts.get(layout.id);
      if (found !== undefined) found.expiresAt = now() + ttl;
    }
  }

  function own(entry: DataCacheEntry): Entry | undefined {
    const found = entries.get(entry.path);
    return found === entry ? found : undefined;
  }

  return {
    acquire(path, acquireOptions = {}) {
      const entry = get(path, acquireOptions);
      entry.refs += 1;
      return entry;
    },
    release(released) {
      const entry = own(released);
      if (entry === undefined) return;
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs > 0) return;
      expireLayouts(entry);
      if (entry.reusable) entry.expiresAt = now() + ttl;
      else if (!retained(entry)) drop(entry);
    },
    retainLayouts(given, levels) {
      // An entry a newer one replaced can still be on screen in a stopped view.
      const entry = own(given) ?? [...holds].find((hold) => hold.entry === given)?.entry;
      if (entry === undefined) return () => undefined;
      const hold: LayoutHold = { entry, levels };
      holds.add(hold);
      return () => {
        if (!holds.delete(hold)) return;
        expireLayouts(entry, levels);
        if (!entry.reusable && !held(entry)) drop(entry);
      };
    },
    prefetch: (path, prefetchOptions) => get(path, { layouts: prefetchOptions?.layouts }),
    seed(path, values, errors = {}) {
      const entry = entries.get(pathKey(path)) ?? create(path);
      entry.reusable = true;
      entry.expiresAt = now() + ttl;
      for (const [key, value] of Object.entries(values)) {
        entry.client.seed(key, value);
        deliver(entry, key, value);
      }
      for (const [key, code] of Object.entries(errors)) {
        const error = new DataLoadError(code);
        entry.streaming.delete(key);
        entry.errors.set(key, error);
        // A server render reads `errors`; writing a signal there is an error in the making.
        if (!isServer) entry.client.fail(key, error);
      }
    },
    stream(path, values) {
      const entry = entries.get(pathKey(path)) ?? create(path);
      entry.reusable = true;
      entry.expiresAt = now() + ttl;
      for (const [key, value] of Object.entries(values)) {
        const settled = Promise.resolve(value).then((data) => {
          if (entry.streaming.get(key) === settled) entry.streaming.delete(key);
          // A server render reads streamed keys from `values`, and writing a
          // signal there is an error in the making.
          if (!isServer) entry.client.seed(key, data);
          deliver(entry, key, data);
          return data;
        });
        // A failed key is the page's to show, not an unhandled rejection.
        settled.catch((error: unknown) => {
          entry.errors.set(key, new DataLoadError(errorCode(error)));
        });
        entry.streaming.set(key, settled);
      }
    },
    has: (path) => fresh(entries.get(pathKey(path))),
    refresh() {
      layouts.clear();
      for (const entry of new Set([...entries.values(), ...[...holds].map((hold) => hold.entry)])) {
        if (held(entry)) {
          entry.reusable = true;
          load(entry);
        } else {
          drop(entry);
        }
      }
    },
    invalidate(given) {
      const path = given === undefined ? undefined : pathKey(given);
      generation += 1;
      layouts.clear();
      for (const entry of entries.values()) {
        if (path !== undefined && entry.path !== path && !entry.path.startsWith(`${path}?`)) continue;
        if (!held(entry)) drop(entry);
        // A held entry keeps serving its views; the next acquire loads afresh.
        else if (path !== undefined || entry.refs === 0) entry.reusable = false;
      }
    },
  };
}
