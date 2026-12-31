// The router's own history. Every entry carries `__idx`, its position in the
// session, in `history.state`. With it a popstate tells how far the user moved,
// so a blocked Back can be undone with `history.go(previous - next)`, and scroll
// positions can be saved per entry.
//
// Nothing here touches `window` until createBrowserHistory runs, so the module
// is safe to import during server rendering. It also names no DOM types, so a
// project without the DOM lib, such as the Go server's render bundle, can
// type-check it.
import { navigationPath } from "./canonical.js";
import { browserHistories, serverLocations, sharedEntries } from "./internal.js";
import { parseQuery, resolvePath } from "./query.js";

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

/** Where `RouterHistory.update` goes. */
export interface HistoryTarget {
  readonly to: string;
  readonly state?: unknown;
}

/**
 * The history a `<RouterView>` drives. The browser history is one; a view
 * beside the page can keep its path in a query param of it, as
 * `createQueryViewHistory` does.
 */
export interface RouterHistory {
  /** The current entry. */
  location(): HistoryLocation;
  /** Adds an entry. Resolves to false if a guard blocked it. */
  push(to: string, state?: unknown): Promise<boolean>;
  /** Swaps the current entry. Resolves to false if a guard blocked it. */
  replace(to: string, state?: unknown): Promise<boolean>;
  /**
   * Pushes or replaces with a target built from the current entry, for writes
   * that keep the rest of the URL, such as one search param. While an earlier
   * `update` waits on a guard, the next one waits its turn, so `build` sees
   * what the first one did. A push, replace or Back drops the ones waiting,
   * and they resolve to false. Optional: without it, `useNavigate` and
   * `useSearchParam` build from `location()` at once.
   */
  update?(action: "push" | "replace", build: () => HistoryTarget): Promise<boolean>;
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
  /**
   * True while the history points nowhere, as a query view history does
   * while its param is missing. A `<RouterView>` renders nothing then, and
   * loads its route again once this turns false. Leave it out for a history
   * that always has an entry.
   */
  closed?(): boolean;
  /**
   * Whether the entry before the current one is known to be this history's
   * own, so `go(-1)` stays in it. False after a direct load or a reload, when
   * nothing tells what comes before. `navigate.back()` asks it, and takes a
   * history that leaves it out to have no known entry before.
   */
  canGoBack?(): boolean;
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

/** The parts of a Navigation API entry a browser history uses. */
export interface HistoryWindowEntry {
  readonly index: number;
  readonly key: string;
  readonly sameDocument: boolean;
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
  /**
   * The Navigation API, where the browser has it. It tells where an entry
   * whose `history.state` other code dropped is, and whether `go()` can move.
   */
  readonly navigation?: {
    readonly currentEntry: HistoryWindowEntry | null;
    entries(): readonly HistoryWindowEntry[];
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

const isPromise = <T>(value: T | Promise<T>): value is Promise<T> => typeof value === "object" && value !== null && "then" in value;

interface GuardEntry {
  readonly check: LeaveCheck;
  readonly when?: (() => boolean) | undefined;
}

/** Runs a listener and allows the navigation unless it called preventDefault in time. */
function leaveCheck(listener: BeforeLeaveListener): LeaveCheck {
  return (update) => {
    let blocked = false;
    const waiting = listener({
      ...update,
      preventDefault: () => {
        blocked = true;
        return undefined;
      },
    });
    return isPromise(waiting) ? waiting.then(() => !blocked) : !blocked;
  };
}

/** The path, query and hash of `location`. */
export function hrefOf(location: Pick<HistoryLocation, "pathname" | "search" | "hash">): string {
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
    // Answers at once unless a guard returns a promise, so navigations in a
    // row each start where the one before ended.
    allow: (update: HistoryUpdate): boolean | Promise<boolean> => {
      const rest = guards.values();
      const next = (): boolean | Promise<boolean> => {
        // Goes on where it stopped: a Set's iterator has no return().
        for (const { check } of rest) {
          const allowed = check(update);
          if (isPromise(allowed)) return allowed.then((yes) => yes && next());
          if (!allowed) return false;
        }
        return true;
      };
      return next();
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

type Move = (action: "push" | "replace", to: string, state: unknown) => boolean | Promise<boolean>;

// The writes both histories share: push and replace overtake what is waiting
// on a guard, and updates take turns.
function createWrites(move: Move) {
  // The last update still waiting, and the count of navigations that overtook them.
  let last: Promise<unknown> | undefined;
  let overtaken = 0;
  const overtake = (): void => {
    overtaken += 1;
    last = undefined;
  };
  const write =
    (action: "push" | "replace") =>
    async (to: string, state?: unknown): Promise<boolean> => {
      overtake();
      return move(action, to, state);
    };
  return {
    overtake,
    push: write("push"),
    replace: write("replace"),
    update: async (action: "push" | "replace", build: () => HistoryTarget): Promise<boolean> => {
      const turn = overtaken;
      const run = (): boolean | Promise<boolean> => {
        if (turn !== overtaken) return false;
        const { to, state } = build();
        return move(action, to, state);
      };
      const moved = last === undefined ? run() : last.then(run);
      if (!isPromise(moved)) return moved;
      // The next one runs even if a guard rejected this one.
      const settled = moved.then(noop, noop);
      // A listener that navigated while this one started has overtaken it.
      if (turn === overtaken) last = settled;
      try {
        return await moved;
      } finally {
        if (last === settled) last = undefined;
      }
    },
  };
}

const noop = (): void => {};

// How long to wait for the popstate of our own go(), in ticks, so that a page
// busy for longer than the whole wait uses up one tick and not all of them.
const RETURN_TICKS = 10;
const RETURN_TICK_MS = 100;

/** A history over the browser's own, with `__idx` stamped into `history.state`. */
export function createBrowserHistory(options: BrowserHistoryOptions = {}): RouterHistory {
  const win = options.window ?? globalWindow();
  const native = win.history;
  const confirmUnload = options.beforeUnload ?? true;
  const registry = createRegistry();
  // Bumped by every navigation. A push still waiting on its guards gives up
  // when a newer navigation starts.
  let navigation = 0;
  // Set while our own history.go() takes the browser back to `current`, after
  // a pop that was blocked or overtaken. Its popstate calls `resolve`, or a
  // timer does when none comes.
  let returning: { readonly done: Promise<void>; readonly resolve: () => void } | undefined;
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
  // Where the browser is. While a pop waits on its guards, `away` is set: the
  // browser has moved and `current` hasn't.
  let at = current.idx;
  let away = false;
  // The lowest index the page has been at since it loaded. It has seen, or
  // could go Back to, every entry from there to the current one.
  let first = current.idx;

  const path = (location: Pick<HistoryLocation, "pathname" | "search">): string => location.pathname + location.search;
  // Copied, since an entry's index is live and turns -1 when replaceState swaps it.
  const nativeEntry = () => {
    const entry = win.navigation?.currentEntry;
    return entry ? { index: entry.index, key: entry.key } : undefined;
  };
  // The browser's own entry and pathname at `at`, to place an entry without a stamp from.
  let seen = { entry: nativeEntry(), pathname: current.pathname };

  function arrive(idx: number): void {
    at = idx;
    seen = { entry: nativeEntry(), pathname: win.location.pathname };
  }

  // The index of the entry the browser moved to, when its state has no stamp:
  // a `#hash` link adds one without us, and other code may have replaced the
  // state of one we stamped.
  function placeUnstamped(): number {
    const entry = nativeEntry();
    if (entry !== undefined && seen.entry !== undefined) {
      const moved = entry.index - seen.entry.index;
      // A new entry at the same index means the browser dropped its oldest one.
      return at + (moved === 0 && entry.key !== seen.entry.key ? 1 : moved);
    }
    const samePage = win.location.pathname === seen.pathname;
    if (path(win.location) === path(current) && (returning !== undefined || !samePage)) return current.idx;
    // A `#hash` link keeps the pathname. Anything else is most likely Back.
    return samePage ? at + 1 : at - 1;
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
    first = Math.min(first, current.idx);
    away = false;
    registry.notify(update);
  }

  function target(to: string, idx: number, state: unknown): HistoryLocation {
    // Not from win.location, which a pop still waiting on its guards has moved.
    const url = new URL(to, win.location.origin + hrefOf(current));
    if (url.origin !== win.location.origin) {
      throw new Error(`gosolid[GS502]: ${url.origin} is another origin`);
    }
    return { pathname: navigationPath(url.pathname, current.pathname), search: url.search, hash: url.hash, state, idx };
  }

  // Restore the displayed page in place if the browser cannot return to its entry.
  function stayHere(): void {
    current = { ...current, idx: at };
    first = Math.min(first, at);
    native.replaceState(stamp(at, current.state), "", hrefOf(current));
    arrive(at);
  }

  // Takes the browser back to `current` after a pop that won't go through.
  function goBack(): void {
    away = false;
    const delta = current.idx - at;
    const entry = nativeEntry();
    const reachable = entry === undefined || win.navigation?.entries()[entry.index + delta]?.sameDocument === true;
    if (delta === 0 || !reachable) {
      // A `#hash` link took the place of the entry the pop had left, or
      // dropped it. Going there would do nothing, or leave the document.
      stayHere();
      return;
    }
    let resolve = noop;
    const done = new Promise<void>((settle) => (resolve = settle));
    const mine = { done, resolve };
    returning = mine;
    native.go(delta);
    // Without the Navigation API, go() may have had nowhere to go.
    const wait = (ticks: number): void => {
      setTimeout(() => {
        if (returning !== mine) return;
        if (ticks > 1) wait(ticks - 1);
        else returned();
      }, RETURN_TICK_MS);
    };
    wait(RETURN_TICKS);
  }

  function returned(): void {
    returning?.resolve();
    returning = undefined;
  }

  function move(action: "push" | "replace", to: string, state: unknown): boolean | Promise<boolean> {
    const id = (navigation += 1);
    // This overtakes a pop still waiting on its guards, so undo that first.
    if (away) goBack();
    const previous = current;
    const delta = action === "push" ? 1 : 0;
    const location = target(to, previous.idx + delta, state);
    const update: HistoryUpdate = { action, location, previous, delta };
    const finish = (allowed: boolean): boolean | Promise<boolean> => {
      if (!allowed || id !== navigation) return false;
      // The browser is on its way back to `previous`.
      if (returning !== undefined) return returning.done.then(() => finish(true));
      // Not from `previous`: the browser may never have come back to it.
      const idx = at + delta;
      if (action === "push") native.pushState(stamp(idx, state), "", hrefOf(location));
      else native.replaceState(stamp(idx, state), "", hrefOf(location));
      arrive(idx);
      commit(idx === location.idx ? update : { ...update, location: { ...location, idx }, previous: { ...previous, idx: idx - delta } });
      return true;
    };
    const allowed = registry.allow(update);
    return isPromise(allowed) ? allowed.then(finish) : finish(allowed);
  }

  const { overtake, ...writes } = createWrites(move);

  // Gives up a pop still waiting on its guards and waits until the browser is
  // on the entry of `current`. A push that waits for the same return goes
  // first: it runs before what is chained to this promise.
  async function rejoin(): Promise<void> {
    // Again if the user went Back or Forward meanwhile and a guard asks.
    while (away || returning !== undefined) {
      if (away) {
        // The guards' answer no longer counts.
        navigation += 1;
        goBack();
      }
      await returning?.done;
      // The browser never came back.
      if (!away && returning === undefined && at !== current.idx) stayHere();
    }
  }

  async function settlePop(id: number, update: HistoryUpdate): Promise<void> {
    let allowed = false;
    try {
      const answer = registry.allow(update);
      allowed = isPromise(answer) ? await answer : answer;
    } finally {
      // A newer navigation decides where the user ends up.
      if (id === navigation) {
        if (allowed) commit(update);
        else goBack();
      }
    }
  }

  function onPopState(): void {
    const raw = native.state;
    const stamped = readStamp(raw);
    const wasAway = away || returning !== undefined;
    arrive(stamped?.idx ?? placeUnstamped());
    if (returning !== undefined) {
      returned();
      // Anywhere else, the user moved on their own before we were back.
      if (stamped !== undefined && at === current.idx) {
        // A `#hash` link took the place of the page's entry meanwhile.
        if (win.location.pathname !== current.pathname) goBack();
        return;
      }
      // A scroll spy may have replaced our state and hash. Restore the
      // stamp without cancelling the write that waited for this return.
      if (stamped === undefined && at === current.idx && path(win.location) === path(current)) {
        const location = read(at, raw);
        native.replaceState(stamp(at, raw), "");
        commit({ action: "pop", location, previous: current, delta: 0 });
        return;
      }
    }
    const id = (navigation += 1);
    overtake();
    const previous = current;
    const location = read(at, stamped === undefined ? raw : stamped.state);
    if (stamped === undefined) native.replaceState(stamp(at, raw), "");
    const update: HistoryUpdate = { action: "pop", location, previous, delta: at - previous.idx };
    // The user went back to where the page still is, so there is nothing to ask.
    // Its state may be gone, and then its hash may have changed too.
    if (update.delta === 0 && (stamped === undefined ? wasAway && path(location) === path(previous) : location.pathname === previous.pathname)) {
      commit(update);
      return;
    }
    away = true;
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

  const history: RouterHistory = {
    location: () => current,
    canGoBack: () => current.idx > first,
    ...writes,
    go(delta) {
      native.go(delta);
    },
    listen: registry.listen,
    beforeLeave: (listener, guardOptions) => guard(leaveCheck(listener), guardOptions),
    guardLeave: guard,
    dispose() {
      win.removeEventListener("popstate", onPopState);
      // No popstate comes to end the wait.
      if (returning !== undefined) navigation += 1;
      returned();
      away = false;
      registry.clear();
      syncUnload();
    },
  };
  serverLocations.set(history, (entry) => ({ ...entry, hash: "", state: undefined }));
  if (typeof window !== "undefined" && win === window) browserHistories.set(history, () => (away || returning !== undefined ? rejoin() : undefined));
  return history;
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

  function move(action: "push" | "replace", to: string, state: unknown): boolean | Promise<boolean> {
    const id = (navigation += 1);
    const previous = at(index);
    const delta = action === "push" ? 1 : 0;
    const parsed = parse(to, hrefOf(previous), previous.idx + delta, state);
    const location = { ...parsed, pathname: navigationPath(parsed.pathname, previous.pathname) };
    const update: HistoryUpdate = { action, location, previous, delta };
    const finish = (allowed: boolean): boolean => {
      if (!allowed || id !== navigation) return false;
      // A push drops the entries ahead of the current one, as a browser does.
      entries.splice(location.idx, entries.length - location.idx, location);
      commit(update);
      return true;
    };
    const allowed = registry.allow(update);
    return isPromise(allowed) ? allowed.then(finish) : finish(allowed);
  }

  const { overtake, ...writes } = createWrites(move);

  async function settleGo(id: number, update: HistoryUpdate): Promise<void> {
    const answer = registry.allow(update);
    if ((isPromise(answer) ? await answer : answer) && id === navigation) commit(update);
  }

  return {
    location: () => at(index),
    canGoBack: () => index > 0,
    ...writes,
    go(delta) {
      const location = entries[index + delta];
      if (delta === 0 || location === undefined) return;
      const id = (navigation += 1);
      overtake();
      void settleGo(id, { action: "pop", location, previous: at(index), delta });
    },
    listen: registry.listen,
    beforeLeave: (listener, options) => registry.add(leaveCheck(listener), options),
    guardLeave: registry.add,
    dispose() {
      registry.clear();
    },
  };
}

/** `history.update`, or a push or replace from its location for one without it. */
export async function updateHistory(history: RouterHistory, action: "push" | "replace", build: () => HistoryTarget): Promise<boolean> {
  if (history.update !== undefined) return history.update(action, build);
  const { to, state } = build();
  return history[action](to, state);
}

/** The history `createQueryViewHistory` returns. */
export interface QueryViewHistory extends RouterHistory {
  /**
   * The path in the param, such as `/details/42?tab=logs`, or undefined
   * while the param is missing or holds an unsafe path.
   */
  path(): string | undefined;
  /** True while `path()` is undefined. */
  closed(): boolean;
  /**
   * The parent's href with the view at `to`: the current URL with the param
   * set. `to` resolves against the view's path, as in `push`.
   */
  href(to: string): string;
  /**
   * Takes the param off the parent's URL, adding an entry unless `replace`
   * is set. Resolves to false if a guard blocked it, and to true at once if
   * the view is closed already.
   */
  close(options?: { readonly replace?: boolean; readonly state?: unknown }): Promise<boolean>;
}

// The paths Go's ValidatePath accepts, before their query: same-origin,
// without backslashes, control characters or `..` segments, encoded or not.
function safePath(path: string): boolean {
  try {
    const decoded = decodeURIComponent(path.replace(/[?#].*$/s, ""));
    // oxlint-disable-next-line no-control-regex
    return path.startsWith("/") && !decoded.startsWith("//") && !/[\\\u0000-\u001f\u007f]/.test(path + decoded) && !decoded.split("/").includes("..");
  } catch {
    return false;
  }
}

/**
 * A history whose entries live in one query param of `parent`, for a named
 * `<RouterView>` shown beside the page, such as a drawer at `?p=/details/42`.
 * Every move goes through `parent`, so the browser's Back and Forward move
 * the view too, and other params and the hash stay as they are. The view is
 * closed while the param is missing, or holds anything but a same-origin
 * path. It uses no `URL`, so it runs in server rendering too.
 *
 * Its listeners hear only moves of the view: one that opens, moves or
 * closes it. Its `beforeLeave` listeners run only when a navigation moves
 * or closes the open view. On a close, `event.location` is
 * `event.previous`. `dispose()` removes what it added to `parent` and
 * leaves `parent` running.
 *
 * `canGoBack()` is true when the entry before shows another path of the view,
 * and the view has been open since. It is false on the entry that opened the
 * view, after a load, and where Back would move only the page.
 */
export function createQueryViewHistory(parent: RouterHistory, param: string): QueryViewHistory {
  const stops = new Set<() => void>();
  const own = (stop: () => void): (() => void) => {
    stops.add(stop);
    return () => {
      stops.delete(stop);
      stop();
    };
  };

  const pathAt = (location: HistoryLocation): string | undefined => {
    const value = parseQuery(location.search).find(([key]) => key === param)?.[1];
    return value !== undefined && safePath(value) ? value : undefined;
  };
  // The view's entry when `parent` is at `location`.
  const entryAt = (location: HistoryLocation): HistoryLocation | undefined => {
    const path = pathAt(location);
    return path === undefined ? undefined : { ...resolvePath(path, "/"), state: location.state, idx: location.idx };
  };
  // Where the view was when last open, or `/` if it never was.
  let last: HistoryLocation = { pathname: "/", search: "", hash: "", state: undefined, idx: 0 };
  const location = (): HistoryLocation => (last = entryAt(parent.location()) ?? last);

  // The parent's href with the param set to `path`, or removed. Other pairs keep their encoding.
  const withPath = (path: string | undefined): string => {
    const { pathname, search, hash } = parent.location();
    const pairs = search
      .slice(1)
      .split("&")
      .filter((pair) => pair !== "" && parseQuery(pair)[0]?.[0] !== param);
    // Slashes stay readable: ?p=/details/42.
    if (path !== undefined) pairs.push(`${encodeURIComponent(param)}=${encodeURIComponent(path).replaceAll("%2F", "/")}`);
    return pathname + (pairs.length > 0 ? `?${pairs.join("&")}` : "") + hash;
  };
  const open = (to: string): string => {
    const from = location();
    const target = resolvePath(to, hrefOf(from));
    const path = hrefOf({ ...target, pathname: navigationPath(target.pathname, from.pathname) });
    if (!safePath(path)) throw new Error(`gosolid[GS511]: unsafe query view path ${path}`);
    return withPath(path);
  };

  // The view's move in a move of `parent`, or undefined when it stays closed or keeps its path.
  const moveOf = (update: HistoryUpdate): HistoryUpdate | undefined => {
    const from = entryAt(update.previous);
    const to = entryAt(update.location);
    if (to === undefined ? from === undefined : from !== undefined && hrefOf(from) === hrefOf(to)) return undefined;
    // Opening comes from nowhere and closing goes nowhere: both name one entry.
    const here = to ?? from ?? last;
    return { action: update.action, location: here, previous: from ?? here, delta: update.delta };
  };

  const closed = (): boolean => pathAt(parent.location()) === undefined;

  // What the view showed at each of the parent's entries seen since the page
  // loaded. Entries of one opening of the view share a `run`.
  const seen = new Map<number, { readonly path: string | undefined; readonly run: object }>();
  const note = (at: HistoryLocation, run: object): void => void seen.set(at.idx, { path: pathAt(at), run });
  note(parent.location(), {});
  own(
    parent.listen(({ action, location: to, previous }) => {
      const from = seen.get(previous.idx);
      const run = from !== undefined && from.path !== undefined && pathAt(to) !== undefined ? from.run : {};
      // Back and Forward to an entry seen before find it as it was.
      if (action !== "pop" || seen.get(to.idx)?.path !== pathAt(to)) note(to, run);
    }),
  );

  const history: QueryViewHistory = {
    location,
    push: async (to, state) => parent.push(open(to), state),
    replace: async (to, state) => parent.replace(open(to), state),
    update: async (action, build) => {
      const inParent = (): HistoryTarget => {
        const { to, state } = build();
        return { to: open(to), state };
      };
      return updateHistory(parent, action, inParent);
    },
    go: (delta) => parent.go(delta),
    listen: (fn) =>
      own(
        parent.listen((update) => {
          const move = moveOf(update);
          if (move !== undefined) fn(move);
        }),
      ),
    beforeLeave: (listener, options) =>
      own(
        parent.beforeLeave(
          (event) => {
            const move = entryAt(event.previous) === undefined ? undefined : moveOf(event);
            return move && listener({ ...move, preventDefault: () => event.preventDefault() });
          },
          // The tab only asks before closing while the view is open.
          { when: () => !closed() && (options?.when?.() ?? true) },
        ),
      ),
    guardLeave: (guard, options) =>
      history.beforeLeave(async (event) => {
        if (!(await guard(event))) event.preventDefault();
      }, options),
    dispose() {
      for (const stop of stops) stop();
      stops.clear();
    },
    path: () => pathAt(parent.location()),
    closed,
    canGoBack() {
      const { idx } = parent.location();
      const now = seen.get(idx);
      const before = seen.get(idx - 1);
      return !closed() && before?.path !== undefined && before.run === now?.run && before.path !== now.path;
    },
    href: open,
    async close(options) {
      if (closed()) return true;
      const to = withPath(undefined);
      return options?.replace === true ? parent.replace(to, options.state) : parent.push(to, options?.state);
    },
  };
  // The view's hash is part of the param, which the server does get.
  sharedEntries.add(history);
  if (serverLocations.has(parent)) serverLocations.set(history, (entry) => ({ ...entry, state: undefined }));
  return history;
}
