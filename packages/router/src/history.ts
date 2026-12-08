// The router's own history. Every entry carries `__idx`, its position in the
// session, in `history.state`. With it a popstate tells how far the user moved,
// so a blocked Back can be undone with `history.go(previous - next)`, and scroll
// positions can be saved per entry.
//
// Nothing here touches `window` until createBrowserHistory runs, so the module
// is safe to import during server rendering. It also names no DOM types, so a
// project without the DOM lib, such as the Go server's render bundle, can
// type-check it.
import { resolvePath } from "./query.js";

/** One entry of a history. */
export interface HistoryLocation {
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
  /** The state given to push or replace. */
  readonly state: unknown;
  /** The entry's position in the session. Push adds one, replace keeps it. */
  readonly idx: number;
}

/** How a navigation happened. `pop` is Back, Forward or `go()`. */
export type HistoryAction = "push" | "replace" | "pop";

/** A navigation, as listeners and guards see it. */
export interface HistoryUpdate {
  readonly action: HistoryAction;
  /** Where the navigation goes. */
  readonly location: HistoryLocation;
  /** Where it comes from. */
  readonly previous: HistoryLocation;
  /** `location.idx - previous.idx`: 1 for push, 0 for replace, negative for Back. */
  readonly delta: number;
}

/**
 * A navigation about to leave the current entry, as `beforeLeave` listeners
 * see it.
 */
export interface BeforeLeaveEvent extends HistoryUpdate {
  /**
   * Blocks the navigation: `push` and `replace` resolve to false, and Back or
   * Forward is undone. A call counts until the listener returns or its
   * promise settles.
   */
  preventDefault(): undefined;
}

/**
 * Runs before the user leaves the current entry. The navigation goes ahead
 * unless the listener calls `event.preventDefault()`. It may be async, as
 * when it waits for a confirmation dialog. One that throws or rejects blocks
 * the navigation too, and `push` or `replace` rejects with its error.
 *
 * It returns nothing. A boolean is a type error, so a guard written for
 * `guardLeave`, where false blocks, can't be passed here and silently allow.
 */
export type BeforeLeaveListener = (event: BeforeLeaveEvent) => undefined | Promise<undefined>;

/**
 * Decides whether the user may leave the current entry. Returning false (or a
 * promise of false) blocks the navigation. A guard that throws blocks it too.
 *
 * @deprecated Use a `BeforeLeaveListener`, which blocks by calling
 * `event.preventDefault()`.
 */
export type LeaveGuard = (update: HistoryUpdate) => boolean | Promise<boolean>;

/** Settings for `beforeLeave`. */
export interface BeforeLeaveOptions {
  /**
   * Whether the listener has anything to protect right now, such as unsaved
   * changes. The browser history asks before the tab closes or reloads only
   * while some listener has no `when` or its `when` returns true. In-app
   * navigations run the listener either way.
   */
  readonly when?: () => boolean;
}

/**
 * The history a `<RouterView>` drives. The browser history is one; a peek view
 * plugs in its own, such as one that keeps its path in `?p=`.
 */
export interface RouterHistory {
  /** The current entry. */
  location(): HistoryLocation;
  /** Adds an entry. Resolves to false if a guard blocked it. */
  push(to: string, state?: unknown): Promise<boolean>;
  /** Swaps the current entry. Resolves to false if a guard blocked it. */
  replace(to: string, state?: unknown): Promise<boolean>;
  /** Moves `delta` entries back (negative) or forward. Guards may undo it. */
  go(delta: number): void;
  /** Calls `fn` after each navigation. Returns a function that stops it. */
  listen(fn: (update: HistoryUpdate) => void): () => void;
  /**
   * Runs `listener` before every navigation away from the current entry,
   * in the order listeners were added. The first one that calls
   * `event.preventDefault()` blocks the navigation, and the rest don't run.
   * Returns a function that removes the listener.
   *
   * ```ts
   * const stop = history.beforeLeave((event) => {
   *   if (dirty() && !confirm("Discard your changes?")) event.preventDefault();
   * }, { when: dirty });
   * ```
   */
  beforeLeave(listener: BeforeLeaveListener, options?: BeforeLeaveOptions): () => void;
  /**
   * Adds a guard that allows the navigation by returning true and blocks it
   * by returning false. Returns a function that removes it.
   *
   * @deprecated Use `beforeLeave`, where the listener blocks by calling
   * `event.preventDefault()`. A guard `() => !dirty()` becomes
   * `(event) => { if (dirty()) event.preventDefault(); }`.
   */
  guardLeave(guard: LeaveGuard, options?: BeforeLeaveOptions): () => void;
  /** Removes every listener, guard and event handler. */
  dispose(): void;
}

/** Settings for createBrowserHistory. */
export interface BrowserHistoryOptions {
  /**
   * Ask the browser to confirm closing or reloading the tab while any guard is
   * registered and its `when` option, if it has one, returns true. Browsers
   * can't wait for a guard, so they ask without running it. Defaults to true.
   */
  readonly beforeUnload?: boolean;
  /** The window to drive. Defaults to the global one. */
  readonly window?: HistoryWindow;
}

/** The parts of `window` a browser history uses. A real `window` fits. */
export interface HistoryWindow {
  readonly location: {
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
    readonly href: string;
    readonly origin: string;
  };
  readonly history: {
    readonly state: unknown;
    pushState(data: unknown, unused: string, url?: string | null): void;
    replaceState(data: unknown, unused: string, url?: string | null): void;
    go(delta?: number): void;
  };
  addEventListener(type: "popstate" | "beforeunload", listener: (event: { preventDefault(): void }) => void): void;
  removeEventListener(type: "popstate" | "beforeunload", listener: (event: { preventDefault(): void }) => void): void;
}

// The global window as this module uses it, undefined during server rendering.
declare const window: HistoryWindow | undefined;

function globalWindow(): HistoryWindow {
  if (typeof window === "undefined") throw new Error("gosolid[GS501]: createBrowserHistory needs a window");
  return window;
}

/** What we keep in `history.state`: the entry's index and the app's own state. */
interface StampedState {
  readonly __idx: number;
  readonly usr: unknown;
}

function readStamp(value: unknown): { readonly idx: number; readonly state: unknown } | undefined {
  if (typeof value !== "object" || value === null || !("__idx" in value)) return undefined;
  const { __idx: idx } = value;
  if (typeof idx !== "number") return undefined;
  return { idx, state: "usr" in value ? value.usr : undefined };
}

function stamp(idx: number, state: unknown): StampedState {
  return { __idx: idx, usr: state };
}

/** Resolves to true when the navigation may go ahead. */
type LeaveCheck = (update: HistoryUpdate) => boolean | Promise<boolean>;

interface GuardEntry {
  readonly check: LeaveCheck;
  readonly when?: (() => boolean) | undefined;
}

/** Runs a listener and allows the navigation unless it called preventDefault in time. */
function leaveCheck(listener: BeforeLeaveListener): LeaveCheck {
  return async (update) => {
    let blocked = false;
    await listener({
      ...update,
      preventDefault: () => {
        blocked = true;
        return undefined;
      },
    });
    return !blocked;
  };
}

function href(location: Pick<HistoryLocation, "pathname" | "search" | "hash">): string {
  return location.pathname + location.search + location.hash;
}

// The listener and guard bookkeeping both histories share.
function createRegistry() {
  const listeners = new Set<(update: HistoryUpdate) => void>();
  const guards = new Set<GuardEntry>();
  return {
    listeners,
    guards,
    notify: (update: HistoryUpdate): void => {
      for (const listener of listeners) listener(update);
    },
    // A guard removed while an earlier one is waiting, as when its component
    // unmounts, is skipped: Set iteration never visits a deleted entry.
    allow: async (update: HistoryUpdate): Promise<boolean> => {
      for (const { check } of guards) {
        if (!(await check(update))) return false;
      }
      return true;
    },
    add: (check: LeaveCheck, options: BeforeLeaveOptions = {}): (() => void) => {
      const entry: GuardEntry = { check, when: options.when };
      guards.add(entry);
      return () => {
        guards.delete(entry);
      };
    },
    /** True while some guard has something to protect, by its `when`. */
    armed: (): boolean => {
      for (const { when } of guards) {
        if (when === undefined || when()) return true;
      }
      return false;
    },
    listen: (fn: (update: HistoryUpdate) => void): (() => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    clear: (): void => {
      listeners.clear();
      guards.clear();
    },
  };
}

/** A history over the browser's own, with `__idx` stamped into `history.state`. */
export function createBrowserHistory(options: BrowserHistoryOptions = {}): RouterHistory {
  const win = options.window ?? globalWindow();
  const native = win.history;
  const confirmUnload = options.beforeUnload ?? true;
  const registry = createRegistry();
  // Bumped by every navigation. A push still waiting on its guards gives up
  // when a newer navigation starts.
  let navigation = 0;
  // Set while our own history.go() undoes a blocked pop, so its popstate is skipped.
  let rollingBack = false;
  let unloadAttached = false;

  function read(idx: number, state: unknown): HistoryLocation {
    const { pathname, search, hash } = win.location;
    return { pathname, search, hash, state, idx };
  }

  // Keep any state the page had before us, under `usr`.
  const initial = native.state;
  const restored = readStamp(initial);
  let current: HistoryLocation;
  if (restored === undefined) {
    native.replaceState(stamp(0, initial), "");
    current = read(0, initial);
  } else {
    current = read(restored.idx, restored.state);
  }

  function onBeforeUnload(event: { preventDefault(): void }): void {
    if (registry.armed()) event.preventDefault();
  }

  function syncUnload(): void {
    const want = confirmUnload && registry.guards.size > 0;
    if (want === unloadAttached) return;
    unloadAttached = want;
    if (want) win.addEventListener("beforeunload", onBeforeUnload);
    else win.removeEventListener("beforeunload", onBeforeUnload);
  }

  function commit(update: HistoryUpdate): void {
    current = update.location;
    registry.notify(update);
  }

  function target(to: string, idx: number, state: unknown): HistoryLocation {
    const url = new URL(to, win.location.href);
    if (url.origin !== win.location.origin) {
      throw new Error(`gosolid[GS502]: ${url.origin} is another origin`);
    }
    return { pathname: url.pathname, search: url.search, hash: url.hash, state, idx };
  }

  async function navigate(action: "push" | "replace", to: string, state: unknown): Promise<boolean> {
    const id = (navigation += 1);
    const previous = current;
    const delta = action === "push" ? 1 : 0;
    const location = target(to, previous.idx + delta, state);
    const update: HistoryUpdate = { action, location, previous, delta };
    if (registry.guards.size > 0 && !(await registry.allow(update))) return false;
    if (id !== navigation) return false;
    if (action === "push") native.pushState(stamp(location.idx, state), "", href(location));
    else native.replaceState(stamp(location.idx, state), "", href(location));
    commit(update);
    return true;
  }

  async function settlePop(id: number, update: HistoryUpdate): Promise<void> {
    let allowed = false;
    try {
      allowed = await registry.allow(update);
    } finally {
      // A newer navigation decides where the user ends up.
      if (id === navigation) {
        if (allowed) {
          commit(update);
        } else {
          rollingBack = true;
          native.go(update.previous.idx - update.location.idx);
        }
      }
    }
  }

  function onPopState(): void {
    if (rollingBack) {
      rollingBack = false;
      return;
    }
    const id = (navigation += 1);
    const previous = current;
    const raw = native.state;
    const stamped = readStamp(raw);
    let location: HistoryLocation;
    if (stamped !== undefined) {
      location = read(stamped.idx, stamped.state);
    } else {
      // A `#hash` link adds an entry without us. Number it as a push would.
      location = read(previous.idx + 1, raw);
      native.replaceState(stamp(location.idx, raw), "");
    }
    const update: HistoryUpdate = { action: "pop", location, previous, delta: location.idx - previous.idx };
    // There is nothing to undo when the index didn't move.
    if (registry.guards.size === 0 || update.delta === 0) {
      commit(update);
      return;
    }
    // A guard that throws leaves an unhandled rejection, after the rollback.
    void settlePop(id, update);
  }

  win.addEventListener("popstate", onPopState);

  function guard(check: LeaveCheck, guardOptions?: BeforeLeaveOptions): () => void {
    const remove = registry.add(check, guardOptions);
    syncUnload();
    return () => {
      remove();
      syncUnload();
    };
  }

  return {
    location: () => current,
    push: (to, state) => navigate("push", to, state),
    replace: (to, state) => navigate("replace", to, state),
    go(delta) {
      native.go(delta);
    },
    listen: registry.listen,
    beforeLeave: (listener, guardOptions) => guard(leaveCheck(listener), guardOptions),
    guardLeave: guard,
    dispose() {
      win.removeEventListener("popstate", onPopState);
      registry.clear();
      syncUnload();
    },
  };
}

// Not URL: quickjs-ng, which renders pages on the Go server, has none.
function parse(to: string, from: string, idx: number, state: unknown): HistoryLocation {
  return { ...resolvePath(to, from), state, idx };
}

/**
 * A history kept in memory, for server rendering and tests. It starts on the
 * last of `initialEntries`.
 */
export function createMemoryHistory(initialEntries: readonly string[] = ["/"]): RouterHistory {
  const registry = createRegistry();
  let navigation = 0;

  const hrefs = initialEntries.length > 0 ? initialEntries : ["/"];
  const entries: HistoryLocation[] = hrefs.map((entry, idx) => parse(entry, "/", idx, undefined));
  let index = entries.length - 1;

  function at(i: number): HistoryLocation {
    const entry = entries[i];
    if (entry === undefined) throw new Error(`gosolid[GS503]: no history entry ${i}`);
    return entry;
  }

  function commit(update: HistoryUpdate): void {
    index = update.location.idx;
    registry.notify(update);
  }

  async function navigate(action: "push" | "replace", to: string, state: unknown): Promise<boolean> {
    const id = (navigation += 1);
    const previous = at(index);
    const delta = action === "push" ? 1 : 0;
    const location = parse(to, href(previous), previous.idx + delta, state);
    const update: HistoryUpdate = { action, location, previous, delta };
    if (registry.guards.size > 0 && !(await registry.allow(update))) return false;
    if (id !== navigation) return false;
    // A push drops the entries ahead of the current one, as a browser does.
    entries.splice(location.idx, entries.length - location.idx, location);
    commit(update);
    return true;
  }

  async function settleGo(id: number, update: HistoryUpdate): Promise<void> {
    if ((await registry.allow(update)) && id === navigation) commit(update);
  }

  return {
    location: () => at(index),
    push: (to, state) => navigate("push", to, state),
    replace: (to, state) => navigate("replace", to, state),
    go(delta) {
      const location = entries[index + delta];
      if (delta === 0 || location === undefined) return;
      const id = (navigation += 1);
      const update: HistoryUpdate = { action: "pop", location, previous: at(index), delta };
      if (registry.guards.size === 0) commit(update);
      else void settleGo(id, update);
    },
    listen: registry.listen,
    beforeLeave: (listener, options) => registry.add(leaveCheck(listener), options),
    guardLeave: registry.add,
    dispose() {
      registry.clear();
    },
  };
}
