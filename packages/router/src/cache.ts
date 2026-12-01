// The data cache every `<RouterView>` under one `<RouterProvider>` shares.
// It keeps one DataClient per pathname, so two views on the same path read the
// same slots, and a peek promoted to the page renders from what the peek
// already loaded instead of asking `/_data` again.
//
// A view holds the entry for its path while it shows it. An entry nobody holds
// stays fresh for `ttl` milliseconds after it was loaded or released, which is
// what preloading and peek promotion live on.
//
// A load nobody holds is a preload, and stays quiet: its redirect, status and
// version skew skip the client's `onRedirect`, `onStatus` and `onVersionSkew`,
// so hovering a link the middleware turns away never moves the page. The
// entry is dropped instead, and the navigation that follows asks again.
import { isServer } from "@solidjs/web";
import { createDataClient, hardNavigate, type DataClient, type DataClientOptions, type DataLoadResult } from "./data-client.js";
import type { JsonValue, MiddlewareContextValue } from "./index.js";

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
  /** Calls `fn` for each value delivered from now on. Returns a function that stops it. */
  listen(fn: (key: string, value: JsonValue) => void): () => void;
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
}

/** Data shared by the views of one router. */
export interface SharedDataCache {
  /** The entry for `path`, loading it unless a fresh one is cached. Hold it until `release`. */
  acquire(path: string, options?: AcquireOptions): DataCacheEntry;
  /** Lets go of an entry from `acquire`. It stays fresh for `ttl`. */
  release(entry: DataCacheEntry): void;
  /**
   * Loads `path` unless a fresh entry has it, without holding it. Until a view
   * acquires the entry, a redirect, status or version skew calls no handler
   * and drops it.
   */
  prefetch(path: string): DataCacheEntry;
  /** Fills `path` with values the server already rendered. No request is made. */
  seed(path: string, values: { readonly [key: string]: JsonValue }): void;
  /**
   * Fills `path` with values still on their way, as a server render does
   * with the loaders it started: each key is seeded when its promise
   * resolves. A rejected key stays pending. No request is made.
   */
  stream(path: string, values: { readonly [key: string]: PromiseLike<JsonValue> }): void;
  /** Whether `path` has a fresh entry. */
  has(path: string): boolean;
  /** Loads every held entry again and drops the rest, as after a server restart. */
  refresh(): void;
  /** Drops `path`, or every entry nobody holds. A held `path` is loaded afresh on its next acquire. */
  invalidate(path?: string): void;
}

interface Entry extends DataCacheEntry {
  result: Promise<DataLoadResult> | undefined;
  readonly values: Map<string, JsonValue>;
  readonly streaming: Map<string, Promise<JsonValue>>;
  readonly listeners: Set<(key: string, value: JsonValue) => void>;
  refs: number;
  /** When an entry nobody holds goes stale. */
  expiresAt: number;
  /** False after a load that didn't end in data, so the next visit asks again. */
  reusable: boolean;
}

/** Creates the cache to pass to `<RouterProvider cache={...}>`. */
export function createSharedDataCache(options: SharedDataCacheOptions = {}): SharedDataCache {
  const { ttl = 10_000, now = Date.now, onRedirect, onStatus, onVersionSkew = hardNavigate, ...clientOptions } = options;
  const entries = new Map<string, Entry>();

  function deliver(entry: Entry, key: string, value: JsonValue): void {
    entry.values.set(key, value);
    for (const listener of entry.listeners) listener(key, value);
  }

  function create(path: string): Entry {
    const entry: Entry = {
      path,
      result: undefined,
      values: new Map(),
      streaming: new Map(),
      listeners: new Set(),
      refs: 0,
      expiresAt: now() + ttl,
      reusable: true,
      client: createDataClient({
        ...clientOptions,
        onData: (key, value) => deliver(entry, key, value),
        onRedirect: (location) => {
          if (entry.refs > 0) onRedirect?.(location);
        },
        onStatus: (status) => {
          if (entry.refs > 0) onStatus?.(status);
        },
        onVersionSkew: (targetPath, buildId) => {
          if (entry.refs > 0) onVersionSkew(targetPath, buildId);
        },
      }),
      context: () => entry.client.context(),
      listen(fn) {
        entry.listeners.add(fn);
        return () => {
          entry.listeners.delete(fn);
        };
      },
    };
    entries.set(path, entry);
    return entry;
  }

  function load(entry: Entry): void {
    const result = entry.client.load(entry.path);
    entry.result = result;
    void result.then((outcome) => {
      if (entry.result !== result || outcome.kind === "done" || outcome.kind === "superseded") return;
      entry.reusable = false;
      if (entry.refs === 0 && entries.get(entry.path) === entry) entries.delete(entry.path);
    });
  }

  function fresh(entry: Entry | undefined): entry is Entry {
    return entry !== undefined && entry.reusable && (entry.refs > 0 || now() < entry.expiresAt);
  }

  function drop(entry: Entry): void {
    entry.client.abort();
    entry.listeners.clear();
    if (entries.get(entry.path) === entry) entries.delete(entry.path);
  }

  function get(path: string, shouldLoad: boolean): Entry {
    const found = entries.get(path);
    if (fresh(found)) return found;
    if (found !== undefined) drop(found);
    const entry = create(path);
    if (shouldLoad) load(entry);
    return entry;
  }

  function own(entry: DataCacheEntry): Entry | undefined {
    const found = entries.get(entry.path);
    return found === entry ? found : undefined;
  }

  return {
    acquire(path, acquireOptions = {}) {
      const entry = get(path, acquireOptions.load ?? true);
      entry.refs += 1;
      return entry;
    },
    release(released) {
      const entry = own(released);
      if (entry === undefined) return;
      entry.refs = Math.max(0, entry.refs - 1);
      if (entry.refs > 0) return;
      if (entry.reusable) entry.expiresAt = now() + ttl;
      else drop(entry);
    },
    prefetch: (path) => get(path, true),
    seed(path, values) {
      const entry = entries.get(path) ?? create(path);
      entry.reusable = true;
      entry.expiresAt = now() + ttl;
      for (const [key, value] of Object.entries(values)) {
        entry.client.seed(key, value);
        deliver(entry, key, value);
      }
    },
    stream(path, values) {
      const entry = entries.get(path) ?? create(path);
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
        settled.catch(() => undefined);
        entry.streaming.set(key, settled);
      }
    },
    has: (path) => fresh(entries.get(path)),
    refresh() {
      for (const entry of entries.values()) {
        if (entry.refs > 0) {
          entry.reusable = true;
          load(entry);
        } else {
          drop(entry);
        }
      }
    },
    invalidate(path) {
      for (const entry of entries.values()) {
        if (path !== undefined && entry.path !== path) continue;
        if (entry.refs === 0) drop(entry);
        // A held entry keeps serving its views; the next acquire loads afresh.
        else if (path !== undefined) entry.reusable = false;
      }
    },
  };
}
