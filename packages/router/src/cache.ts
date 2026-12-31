// The data cache every `<RouterView>` under one `<RouterProvider>` shares.
// It keeps one DataClient per pathname, so two views on the same path read the
// same slots, and a peek promoted to the page renders from what the peek
// already loaded instead of asking `/_data` again.
//
// A view holds the entry for its path while it shows it. An entry nobody holds
// stays fresh for `ttl` milliseconds after it was loaded or released, which is
// what preloading and peek promotion live on. One with a failed key doesn't:
// the views that show it keep it, and the next visit asks again.
//
// Layout data outlives the entry that loaded it. Each layout's values are
// kept by the params in the layout's folder and the server functions and inputs
// its keys call, so a route under the same layout with the same params and
// inputs starts with them, and its `/_data` load skips that level. They stay while a held
// entry shows them, and for `ttl` after; a revalidation or a refresh drops
// them. Loads are numbered, so the answer of the newest one counts, whichever
// order they land in. A failure counts too: it takes the value before it out,
// and the next route under the layout asks again. A cached entry takes over
// the newer values when a view comes back to it.
//
// A view the middleware stopped still shows layouts of the page before, but
// not the page. It keeps those layouts with `retainLayouts` and lets go of the
// entry, so the page's own data goes stale `ttl` after it left the screen.
//
// Middleware runs on the whole query in a server render, but only on the part
// the loaders read in a `/_data` load. So data a server rendered for a query
// with more in it can be seeded for that `fullPath` alone: no other query gets
// the entry, its layouts' data isn't shared, and it sits beside the path's own.
// The next load of the path takes its place, once no view shows it.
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
  /**
   * The middleware context for the not-found page in place of the path's own,
   * once a required key found nothing. Undefined when the path's `context`
   * serves that page too, and null when a server render's middleware stopped
   * the request after its HTML was on its way. Not reactive: it is in before
   * the failure that brings the not-found page up.
   */
  readonly notFoundContext: MiddlewareContextValue | null | undefined;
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
export interface SharedDataCacheOptions extends Omit<DataClientOptions, "onData" | "onFail" | "onContext" | "onNotFoundContext"> {
  /** How long an entry nobody holds and no key of failed stays fresh, in milliseconds. Defaults to 10 seconds. */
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
   * Whether `layouts` leaves out the data of a layout whose module is still
   * loading. The levels it has are seeded and skipped as usual, but the entry
   * takes its layouts from a later call that has them all.
   */
  readonly layoutsPending?: boolean | undefined;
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
  /**
   * Where a full page load should go if the server turns out to run another
   * build: the page's whole destination, asked for when that happens. `path`
   * has no hash, and only the query params a loader reads. Defaults to `path`.
   */
  readonly destination?: (() => string) | undefined;
  /**
   * Names `path` together with the whole query its middleware sees. An entry
   * `seed` filled under the same name is used before the path's own. A custom
   * cache has to compare it as it is, and never give such an entry to a call
   * with another `fullPath` or none.
   */
  readonly fullPath?: string | undefined;
}

/**
 * Data shared by the views of one router. A path may come raw or percent-encoded:
 * `/orgs/café` and `/orgs/caf%C3%A9` are one entry, whose `path` is the encoded form.
 */
export interface SharedDataCache {
  /** The entry for `path`, loading it unless a fresh one is cached. Hold it until `release`. */
  acquire(path: string, options?: AcquireOptions): DataCacheEntry;
  /** Lets go of an entry from `acquire`. It stays fresh for `ttl`, unless a key of it failed. */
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
  prefetch(path: string, options?: Pick<AcquireOptions, "layouts" | "layoutsPending" | "fullPath">): DataCacheEntry;
  /**
   * Fills `path` with values the server already rendered, the codes of the
   * keys that failed there, and the entry's `notFoundContext`. No request is made.
   * With `fullPath`, only an `acquire` or `prefetch` with the same one may get
   * them, and other paths get none of their layouts' data. A custom cache that
   * can't keep them apart has to ignore such a call, not fill `path`.
   */
  seed(
    path: string,
    values: { readonly [key: string]: JsonValue },
    errors?: { readonly [key: string]: DataErrorCode },
    notFoundContext?: MiddlewareContextValue | null,
    fullPath?: string,
  ): void;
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
  /** Its key in `entries`: the path, or the `fullPath` of the one query it is for. */
  readonly key: string;
  readonly client: ReloadableDataClient;
  result: Promise<DataLoadResult> | undefined;
  readonly values: Map<string, JsonValue>;
  readonly streaming: Map<string, Promise<JsonValue>>;
  readonly errors: Map<string, DataLoadError>;
  readonly listeners: Set<(key: string, value: JsonValue) => void>;
  readonly watchers: Set<(outcome: DataLoadResult) => void>;
  notFoundContext: MiddlewareContextValue | null | undefined;
  refs: number;
  /** When an entry nobody holds goes stale. */
  expiresAt: number;
  /** False after a load that didn't end in data, so the next visit asks again. */
  reusable: boolean;
  /** The keys whose last answer was a failure. */
  readonly failed: Set<string>;
  /** The number of the entry's last load. */
  load: number;
  /** The layout levels that load skipped. */
  skipped: readonly number[];
  /** Whether that load ended, in data or a failure, with nothing more to come. */
  ended: boolean;
  /** The number of the load each settled key's answer came from. */
  readonly loads: Map<string, number>;
  layouts?: readonly (LayoutData | undefined)[] | undefined;
  destination?: (() => string) | undefined;
}

interface LayoutHold {
  readonly entry: Entry;
  readonly levels: number;
}

/** The latest answer for a layout key, shared by every entry under that layout. */
interface LayoutAnswer {
  /** Undefined when the key failed. */
  readonly value: JsonValue | undefined;
  /** The number of the load it came from. */
  readonly load: number;
  expiresAt: number;
}

function subscribe<T>(set: Set<T>, fn: T): () => void {
  set.add(fn);
  return () => set.delete(fn);
}

const adopters = new WeakMap<DataCacheEntry, (levels: readonly (LayoutData | undefined)[] | undefined) => void>();

/**
 * Tells the cache `entry` came from the layouts of its route, when they were
 * still loading as it was acquired. Its layout data is shared from then on.
 */
export function adoptLayouts(entry: DataCacheEntry, levels: readonly (LayoutData | undefined)[] | undefined): void {
  adopters.get(entry)?.(levels);
}

// Whether a cache of this module made the entry, one it dropped too: a view may still show it.
const isEntry = (entry: DataCacheEntry | undefined): entry is Entry => entry !== undefined && adopters.has(entry);

/** Creates the cache to pass to `<RouterProvider cache={...}>`. */
export function createSharedDataCache(options: SharedDataCacheOptions = {}): SharedDataCache {
  const { ttl = 10_000, now = Date.now, onRedirect, onStatus, onVersionSkew = hardNavigate, ...clientOptions } = options;
  const entries = new Map<string, Entry>();
  /** By layout id, then by the layout's own key. */
  const layouts = new Map<string, Map<string, LayoutAnswer>>();
  let lastLoad = 0;
  // Loads up to this one ran before the last invalidation, so what they still bring isn't shared.
  let invalidated = 0;
  const holds = new Set<LayoutHold>();

  const retained = (entry: Entry): boolean => [...holds].some((hold) => hold.entry === entry);
  // Whether a view shows any of the entry, so its loads aren't quiet preloads.
  const held = (entry: Entry): boolean => entry.refs > 0 || retained(entry);

  function forgetLayouts(): void {
    layouts.clear();
    invalidated = lastLoad;
  }

  // Keeps an answer for one of the entry's layout keys for the routes after it.
  // Returns whether a newer one took its place in the entry.
  function keep(entry: Entry, key: string, from: number, value: JsonValue | undefined): boolean {
    const [, level, name] = /^\$layout\[(\d+)\]\.(.+)$/s.exec(key) ?? [];
    const id = entry.layouts?.[Number(level)]?.id;
    if (name === undefined || id === undefined) return false;
    let answers = layouts.get(id);
    if (from > invalidated) {
      if (answers === undefined) layouts.set(id, (answers = new Map()));
      const before = answers.get(name);
      if (!(before && before.load > from)) answers.set(name, { value, load: from, expiresAt: now() + ttl });
    }
    return pull(entry, key, answers?.get(name));
  }

  function deliver(entry: Entry, key: string, value: JsonValue, from = entry.load): void {
    entry.values.set(key, value);
    entry.failed.delete(key);
    entry.loads.set(key, from);
    if (keep(entry, key, from, value)) return;
    for (const listener of entry.listeners) listener(key, value);
  }

  function fail(entry: Entry, key: string, from = entry.load): void {
    entry.failed.add(key);
    entry.loads.set(key, from);
    keep(entry, key, from, undefined);
  }

  // Moves one layout key of the entry on to `answer`, the shared one, if a
  // newer load brought it. Returns whether it did.
  function pull(entry: Entry, key: string, answer: LayoutAnswer | undefined): boolean {
    if (isServer || answer?.value === undefined || answer.load <= (entry.loads.get(key) ?? entry.load)) return false;
    entry.client.seed(key, answer.value);
    entry.failed.delete(key);
    entry.loads.set(key, answer.load);
    // `values` are what this path's own load got past the middleware with, so
    // one still waiting on it gets no value from another path.
    if (entry.values.has(key)) {
      entry.values.set(key, answer.value);
      for (const listener of entry.listeners) listener(key, answer.value);
    }
    return true;
  }

  function pullAll(entry: Entry): void {
    for (const { key, answer } of layoutAnswers(entry)) pull(entry, key, answer);
  }

  /** Every layout key of `entry`, with the shared answer for it. */
  function* layoutAnswers(entry: Entry): Generator<{ readonly level: number; readonly key: string; readonly answer: LayoutAnswer | undefined }> {
    for (const [level, layout] of (entry.layouts ?? []).entries()) {
      for (const name of layout?.keys ?? []) yield { level, key: layoutKey(level, name), answer: layouts.get(layout?.id ?? "")?.get(name) };
    }
  }

  // A load that broke off leaves the keys it never settled reading as failed
  // in the views that show it. Nobody saw a preload's, so those don't count.
  function failMissing(entry: Entry): void {
    if (!entry.ended || !held(entry)) return;
    for (const { level, key } of layoutAnswers(entry)) {
      if (!entry.skipped.includes(level) && entry.loads.get(key) === undefined) fail(entry, key);
    }
  }

  // The layout's values by key, if none failed and each is recent or on
  // screen. One a held entry has yet to load, or saw fail, isn't on screen.
  function freshLayout(layout: LayoutData): ReadonlyMap<string, LayoutAnswer> | undefined {
    const answers = layouts.get(layout.id);
    const shows = (entry: Entry, answer: LayoutAnswer, levels = Infinity): boolean =>
      [...layoutAnswers(entry)].some((item) => item.level < levels && item.answer === answer && entry.loads.get(item.key) === answer.load);
    const shown = (answer: LayoutAnswer): boolean =>
      [...holds].some(({ entry, levels }) => shows(entry, answer, levels)) || [...entries.values()].some((entry) => entry.refs > 0 && shows(entry, answer));
    const usable = layout.keys.every((key) => {
      const answer = answers?.get(key);
      return answer?.value !== undefined && (now() < answer.expiresAt || shown(answer));
    });
    return usable ? answers : undefined;
  }

  function adopt(entry: Entry, levels: readonly (LayoutData | undefined)[] | undefined): void {
    // Without its layouts, an entry for one query shares none of their data.
    if (levels === undefined || entry.layouts !== undefined || entry.key !== entry.path) return;
    entry.layouts = levels;
    for (const [key, from] of entry.loads) {
      if (entry.failed.has(key)) keep(entry, key, from, undefined);
      else if (entry.values.has(key)) keep(entry, key, from, entry.values.get(key));
    }
    failMissing(entry);
  }

  function create(given: string, cacheKey: string): Entry {
    const path = pathKey(given);
    const client = createReloadableDataClient({
      ...clientOptions,
      onData: (key, value) => deliver(entry, key, value),
      onNotFoundContext: (context) => (entry.notFoundContext = context),
      onFail: (key) => fail(entry, key),
      onRedirect: (location) => {
        if (held(entry)) onRedirect?.(location);
      },
      onStatus: (status) => {
        if (held(entry)) onStatus?.(status);
      },
      onVersionSkew: (targetPath, buildId) => {
        if (held(entry)) onVersionSkew(entry.destination?.() ?? targetPath, buildId);
      },
    });
    const entry: Entry = {
      key: cacheKey,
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
      failed: new Set(),
      load: 0,
      skipped: [],
      ended: false,
      loads: new Map(),
      // A retry loads the entry through the cache, so its watchers see a
      // redirect or status the retry ends in.
      client: { ...client, createDataRead: <T>(key: string): DataRead<T> => ({ ...client.createDataRead<T>(key), retry: () => load(entry, { key }) }) },
      context: () => client.context(),
      notFoundContext: undefined,
      listen: (fn) => subscribe(entry.listeners, fn),
      watch: (fn) => subscribe(entry.watchers, fn),
    };
    entries.set(cacheKey, entry);
    adopters.set(entry, (levels) => {
      // One dropped since has nothing to share.
      if (!own(entry)) return;
      adopt(entry, levels);
      pullAll(entry);
    });
    return entry;
  }

  function load(entry: Entry, reloadOptions?: Parameters<ReloadableDataClient["reload"]>[1]): void {
    const skip = reloadOptions?.skip ?? [];
    entry.load = lastLoad += 1;
    entry.skipped = skip;
    entry.ended = false;
    entry.failed.clear();
    // Only a new entry skips levels, and it has nothing but their seeds.
    if (skip.length === 0) entry.loads.clear();
    const result = entry.client.reload(entry.path, reloadOptions);
    entry.result = result;
    void result.then((outcome) => {
      if (entry.result === result && (outcome.kind === "done" || outcome.kind === "failed")) {
        entry.ended = true;
        failMissing(entry);
      }
      // A copy: a watcher that re-subscribes would otherwise run forever.
      for (const fn of Array.from(entry.watchers)) fn(outcome);
      if (entry.result !== result || outcome.kind === "done" || outcome.kind === "superseded") return;
      entry.reusable = false;
      if (!held(entry) && own(entry)) entries.delete(entry.key);
    });
  }

  function fresh(entry: Entry | undefined): boolean {
    if (entry === undefined || !entry.reusable) return false;
    if (entry.refs > 0) return true;
    // Failures the server rendered are for the view that hydrates them, which
    // hasn't acquired the entry yet. A preload's are for nobody.
    if (now() >= entry.expiresAt || (entry.failed.size > 0 && entry.result !== undefined)) return false;
    // A layout key that failed since on another route is asked for again.
    for (const { key, answer } of layoutAnswers(entry)) {
      if (answer !== undefined && answer.value === undefined && answer.load > (entry.loads.get(key) ?? entry.load)) return false;
    }
    return true;
  }

  function drop(entry: Entry): void {
    entry.client.abort();
    entry.listeners.clear();
    for (const hold of holds) if (hold.entry === entry) holds.delete(hold);
    if (own(entry)) entries.delete(entry.key);
  }

  function get(path: string, { load: shouldLoad = true, layouts: levels, layoutsPending = false, keepValues = false, shown, fullPath }: AcquireOptions): Entry {
    const all = layoutsPending ? undefined : levels;
    // Reloaded on screen, values a server rendered for one query stay with it.
    // fullPath is an opaque scope. Escaping its separators would alias ids ending in %23%23.
    let key = fullPath ?? pathKey(path);
    let found = entries.get(key);
    if (!(fresh(found) || (keepValues && found && held(found)))) found = entries.get((key = pathKey(path)));
    if (found !== undefined && fresh(found)) {
      adopt(found, all);
      pullAll(found);
      return found;
    }
    // An entry whose layouts are on screen only makes way for the new one: a
    // layout value still loading has to arrive.
    if (found !== undefined && !(found.reusable && retained(found))) drop(found);
    const entry = create(path, key);
    // Only the reads get them: `values` and the layouts' data wait for the load.
    if (keepValues) found?.client.copyTo(entry.client);
    const skip: number[] = [];
    levels?.forEach((layout, level) => {
      if (layout === undefined) return;
      // The reads of a layout on screen start with the values it has there.
      const from = isEntry(shown) ? shown : undefined;
      const prefix = layoutKey(from?.layouts?.findIndex((other) => other?.id === layout.id) ?? -1, "");
      from?.client.copyTo(entry.client, (name) => (name.startsWith(prefix) ? layoutKey(level, name.slice(prefix.length)) : undefined));
      // Data in hand seeds them, and its level isn't loaded again.
      const answers = freshLayout(layout);
      if (answers === undefined) return;
      for (const [name, { value, load: number }] of answers) {
        if (value === undefined) continue;
        entry.client.seed(layoutKey(level, name), value);
        entry.loads.set(layoutKey(level, name), number);
      }
      skip.push(level);
    });
    adopt(entry, all);
    if (shouldLoad) load(entry, { skip });
    return entry;
  }

  function expireLayouts(entry: Entry, levels = Infinity): void {
    for (const { level, key, answer } of layoutAnswers(entry)) {
      if (level < levels && answer !== undefined && answer.load === entry.loads.get(key)) answer.expiresAt = now() + ttl;
    }
  }

  /** Whether the cache still has `entry`, and hasn't dropped it for a newer one. */
  function own(entry: DataCacheEntry): entry is Entry {
    return isEntry(entry) && entries.get(entry.key) === entry;
  }

  /** The entry to seed for `path`, or for one query of it. */
  function open(path: string, key = pathKey(path)): Entry {
    const entry = entries.get(key) ?? create(path, key);
    entry.reusable = true;
    entry.expiresAt = now() + ttl;
    return entry;
  }

  return {
    acquire(path, acquireOptions = {}) {
      const entry = get(path, acquireOptions);
      entry.destination = acquireOptions.destination ?? entry.destination;
      entry.refs += 1;
      return entry;
    },
    release(entry) {
      if (!own(entry)) return;
      if (entry.refs > 0) entry.refs -= 1;
      if (entry.refs > 0) return;
      expireLayouts(entry);
      if (entry.reusable && entry.failed.size === 0) entry.expiresAt = now() + ttl;
      else if (retained(entry)) entry.expiresAt = now();
      else drop(entry);
    },
    retainLayouts(entry, levels) {
      // An entry a newer one replaced can still be on screen in a stopped view.
      if (!isEntry(entry) || !(own(entry) || retained(entry))) return () => undefined;
      const hold: LayoutHold = { entry, levels };
      holds.add(hold);
      return () => {
        if (!holds.delete(hold)) return;
        expireLayouts(entry, levels);
        if (!entry.reusable && !held(entry)) drop(entry);
      };
    },
    prefetch: (path, prefetchOptions = {}) => get(path, prefetchOptions),
    seed(path, values, errors = {}, notFoundContext, fullPath) {
      const entry = open(path, fullPath);
      if (notFoundContext !== undefined) entry.notFoundContext = notFoundContext;
      const from = (lastLoad += 1);
      for (const [key, value] of Object.entries(values)) {
        entry.client.seed(key, value);
        deliver(entry, key, value, from);
      }
      for (const [key, code] of Object.entries(errors)) {
        const error = new DataLoadError(code);
        entry.streaming.delete(key);
        entry.errors.set(key, error);
        // A server render reads `errors`; writing a signal there is an error in the making.
        if (isServer) continue;
        entry.client.fail(key, error);
        fail(entry, key, from);
      }
    },
    stream(path, values) {
      const entry = open(path);
      const from = (lastLoad += 1);
      for (const [key, value] of Object.entries(values)) {
        const settled = Promise.resolve(value).then((data) => {
          if (entry.streaming.get(key) === settled) entry.streaming.delete(key);
          // A server render reads streamed keys from `values`, and writing a
          // signal there is an error in the making.
          if (!isServer) entry.client.seed(key, data);
          deliver(entry, key, data, from);
          return data;
        });
        // A failed key is the page's to show, not an unhandled rejection.
        settled.catch((error: unknown) => {
          entry.errors.set(key, error instanceof DataLoadError ? error : new DataLoadError(errorCode(error)));
        });
        entry.streaming.set(key, settled);
      }
    },
    has: (path) => fresh(entries.get(pathKey(path))),
    refresh() {
      forgetLayouts();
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
      forgetLayouts();
      for (const entry of entries.values()) {
        if (path !== undefined && entry.path !== path && !entry.path.startsWith(`${path}?`)) continue;
        if (!held(entry)) drop(entry);
        // A held entry keeps serving its views; the next acquire loads afresh.
        else if (path !== undefined || entry.refs === 0) entry.reusable = false;
      }
    },
  };
}
