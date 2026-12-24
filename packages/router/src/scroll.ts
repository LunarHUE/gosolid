import type { HistoryUpdate, RouterHistory } from "./history.js";
import { browserHistories, viewsLoading } from "./internal.js";

// Scroll positions are saved per history entry, keyed by its `__idx`. Back and
// Forward put the page back where the user left it; a push starts at the top,
// or at the `#hash` target; a replace, such as a filter change written to the
// search params, leaves the page where it is. Like history.ts, nothing touches `window` until a
// scroll manager is used.
//
// A router renders the page after the history moved, so a saved offset may be
// past the end of the page still showing, and a `#hash` target may not exist
// yet. The manager then aims again each frame until the views on that history
// have loaded and the page has settled. It stops early if the user or anything
// else scrolls.
//
// Positions of a browser history also go to sessionStorage when the document
// is left, so a reload, or Back to an entry of an earlier page load, finds them.

/** A scroll offset in pixels. */
export interface ScrollPosition {
  readonly x: number;
  readonly y: number;
}

/** Where a scroll manager reads and writes the scroll offset. */
export interface ScrollTarget {
  get(): ScrollPosition;
  set(position: ScrollPosition): void;
  /** Scrolls to the element with this id. Returns false if there is none. */
  scrollToId(id: string): boolean;
}

/**
 * Runs after the scroll manager has handled a navigation. Use it to move focus
 * or announce the new page to screen readers.
 */
export type OnNavigate = (update: HistoryUpdate) => void;

/** Settings for createScrollManager. */
export interface ScrollManagerOptions {
  /**
   * Never scroll. Positions are still saved. A peek view sets this so opening
   * or closing it leaves the page behind it where it was.
   */
  readonly disabled?: boolean;
  /** Return false to leave the scroll alone for one navigation. */
  readonly shouldScroll?: (update: HistoryUpdate) => boolean;
  /** Called after every navigation the manager handles, scrolled or not. */
  readonly onNavigate?: OnNavigate;
  /** Defaults to the window. */
  readonly target?: ScrollTarget;
}

/** Saves and restores scroll positions by history entry. */
export interface ScrollManager {
  /** Saves the current offset under `idx`. */
  save(idx: number): void;
  /** The offset saved under `idx`, if any. */
  position(idx: number): ScrollPosition | undefined;
  /**
   * Handles a navigation that already happened: saves the offset of the entry
   * it left, then scrolls. A router that renders the new page asynchronously
   * calls this once the page is in the document.
   */
  handle(update: HistoryUpdate): void;
  /**
   * Calls `handle` on every navigation of `history` and turns off the
   * browser's own scroll restoration while the document is showing. The first
   * manager on a browser history, unless it is `disabled` or has a `target`,
   * also keeps positions across page loads, and restores the current entry's
   * after a reload. Returns a function that undoes it all.
   */
  attach(history: RouterHistory): () => void;
}

interface StyleDeclaration {
  getPropertyValue(name: string): string;
  getPropertyPriority(name: string): string;
  setProperty(name: string, value: string, priority: string): void;
}

/** What the manager reads of an input event. */
interface InputEvent {
  readonly type: string;
  readonly key?: string;
}

type WindowEvent = "pagehide" | "pageshow" | "wheel" | "touchmove" | "keydown" | "pointerdown" | "pointerup" | "scroll";

// The parts of `window` the default target uses. Named here instead of taken
// from the DOM lib, like HistoryWindow.
interface ScrollWindow {
  readonly scrollX: number;
  readonly scrollY: number;
  readonly innerHeight: number;
  scrollTo(x: number, y: number): void;
  readonly document: {
    readonly readyState: string;
    readonly documentElement: { readonly scrollHeight: number; readonly style: StyleDeclaration };
    getElementById(id: string): { scrollIntoView(): void } | null;
    addEventListener(type: "visibilitychange", listener: () => void): void;
    removeEventListener(type: "visibilitychange", listener: () => void): void;
  };
  readonly history: { scrollRestoration: "auto" | "manual" };
  readonly location: { readonly href: string; readonly hash: string };
  readonly sessionStorage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  readonly performance: { getEntriesByType?(type: "navigation"): readonly { readonly type?: string }[] };
  /** The Navigation API, which older browsers don't have. */
  readonly navigation?: { readonly currentEntry: { readonly key: string } | null };
  addEventListener(type: WindowEvent, listener: (event: InputEvent) => void, options?: { readonly capture: boolean; readonly passive: boolean }): void;
  removeEventListener(type: WindowEvent, listener: (event: InputEvent) => void, options?: { readonly capture: boolean }): void;
}

// The globals as this module uses them, undefined during server rendering.
declare const window: ScrollWindow | undefined;
declare const requestAnimationFrame: ((fn: () => void) => number) | undefined;
declare const cancelAnimationFrame: (id: number) => void;

function globalWindow(): ScrollWindow {
  if (typeof window === "undefined") throw new Error("gosolid[GS504]: scrolling needs a window");
  return window;
}

/** What the manager asks of the window beyond a ScrollTarget. */
interface WindowTarget extends ScrollTarget {
  /** The element with this id, to compare. */
  element(id: string): object | null;
  /** Whether the page is scrolled as far down as it goes. */
  atEnd(): boolean;
  /** Turns off scroll anchoring and smooth scrolling, which would both look like the user scrolling. Returns a function that puts them back. */
  steady(): () => void;
  /** Calls `fn` when the user scrolls the window or an element in it. Returns a function that stops it. */
  onInput(fn: () => void): () => void;
}

// Arrow left and right are left out: with a modifier they are Back and Forward.
const SCROLL_KEYS: readonly string[] = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Tab"];
const INPUTS = ["wheel", "touchmove", "keydown", "pointerdown", "pointerup", "scroll"] as const;
const LISTEN = { capture: true, passive: true };

// The inline styles of <html> that steady() replaced, and how many calls hold
// them. Managers share the element, so the last one to finish puts them back.
let steadied = 0;
let replacedStyles: readonly (readonly [name: string, value: string, priority: string])[] = [];

function windowTarget(): WindowTarget {
  const win = globalWindow();
  return {
    get: () => ({ x: win.scrollX, y: win.scrollY }),
    set: (position) => win.scrollTo(position.x, position.y),
    scrollToId(id) {
      const element = win.document.getElementById(id);
      if (element === null) return false;
      element.scrollIntoView();
      return true;
    },
    element: (id) => win.document.getElementById(id),
    atEnd: () => win.scrollY + win.innerHeight >= win.document.documentElement.scrollHeight - 1,
    steady() {
      const { style } = win.document.documentElement;
      if (steadied === 0) {
        replacedStyles = ["overflow-anchor", "scroll-behavior"].map((name) => [name, style.getPropertyValue(name), style.getPropertyPriority(name)]);
        style.setProperty("overflow-anchor", "none", "important");
        style.setProperty("scroll-behavior", "auto", "important");
        // Chrome scrolls by the last computed style, and reading the layout computes it.
        void win.document.documentElement.scrollHeight;
      }
      steadied += 1;
      return () => {
        steadied -= 1;
        if (steadied > 0) return;
        for (const args of replacedStyles) style.setProperty(...args);
      };
    },
    onInput(fn) {
      // A press alone may be a click on a link. With a scroll it drags a scrollbar.
      let pressed = false;
      const listener = ({ type, key }: InputEvent): void => {
        if (type === "pointerdown" || type === "pointerup") pressed = type === "pointerdown";
        else if (type === "scroll" ? pressed : type !== "keydown" || SCROLL_KEYS.includes(key ?? "")) fn();
      };
      for (const type of INPUTS) win.addEventListener(type, listener, LISTEN);
      return () => {
        for (const type of INPUTS) win.removeEventListener(type, listener, LISTEN);
      };
    },
  };
}

const STORAGE_KEY = "gosolid:scroll";
/** How many entries' positions sessionStorage keeps. */
const STORED_ENTRIES = 200;

const isPosition = (value: unknown): value is ScrollPosition =>
  typeof value === "object" && value !== null && "x" in value && typeof value.x === "number" && "y" in value && typeof value.y === "number";

function readStored(win: ScrollWindow): Map<string, ScrollPosition> {
  const stored = new Map<string, ScrollPosition>();
  try {
    const parsed: unknown = JSON.parse(win.sessionStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return stored;
    for (const item of parsed as readonly unknown[]) {
      if (!Array.isArray(item)) continue;
      const [key, position] = item as readonly unknown[];
      if (typeof key === "string" && isPosition(position)) stored.set(key, position);
    }
  } catch {
    // Storage is blocked, or holds something else.
  }
  return stored;
}

function writeStored(win: ScrollWindow, positions: ReadonlyMap<string, ScrollPosition>): void {
  try {
    win.sessionStorage.setItem(STORAGE_KEY, JSON.stringify([...positions].slice(-STORED_ENTRIES)));
  } catch {
    // Storage is blocked or full. Positions still last until the page unloads.
  }
}

// Names the browser's current entry across page loads. `__idx` alone can't:
// it starts at 0 again when the user comes back to the app through a link.
// Older browsers get a digest of the URL with it, since a query or hash can
// hold secrets that don't belong in storage.
function entryKey(win: ScrollWindow, idx: number): string {
  const key = win.navigation?.currentEntry?.key;
  if (key !== undefined) return key;
  let digest = 0;
  // oxlint-disable-next-line unicorn/prefer-code-point
  for (const char of win.location.href) digest = (Math.imul(digest, 31) + char.charCodeAt(0)) | 0;
  return `${idx} ${digest}`;
}

/** The histories whose positions a manager keeps across page loads. A second manager would save where the first one scrolled to. */
const keptHistories = new WeakSet<RouterHistory>();

function decodeHash(hash: string): string {
  const id = hash.slice(1);
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** How long to keep aiming once the views have loaded, for a page that isn't long enough or lacks the `#hash` target. */
const SETTLE_MS = 1000;
/** The longest to keep aiming at all, so a load that never ends doesn't hold the page. */
const AIM_MS = 30_000;
/** How many frames in a row must be on target, with nothing loading, before the manager lets go. */
const SETTLE_FRAMES = 3;

const same = (a: ScrollPosition, b: ScrollPosition): boolean => a.x === b.x && a.y === b.y;
// Browsers may round an offset to device pixels.
const near = (a: ScrollPosition, b: ScrollPosition): boolean => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1;
const TOP: ScrollPosition = { x: 0, y: 0 };

/** Where the manager is trying to scroll: a saved offset, or the element with an id. */
type Goal = ScrollPosition | string;

// Runs `fn` on the next animation frame, or soon where there are no frames.
function nextFrame(fn: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(fn);
    return () => cancelAnimationFrame(id);
  }
  const id = setTimeout(fn, 16);
  return () => clearTimeout(id);
}

// Turns off the browser's scroll restoration while the document shows.
function takeOver(win: ScrollWindow): () => void {
  const native = win.history;
  const before = native.scrollRestoration;
  native.scrollRestoration = "manual";
  // The browser restores the entry it loads next sooner than a script can.
  const onHide = (): void => {
    native.scrollRestoration = "auto";
  };
  // Back from the back/forward cache.
  const onShow = (): void => {
    native.scrollRestoration = "manual";
  };
  win.addEventListener("pagehide", onHide);
  win.addEventListener("pageshow", onShow);
  return () => {
    win.removeEventListener("pagehide", onHide);
    win.removeEventListener("pageshow", onShow);
    native.scrollRestoration = before;
  };
}

/** Creates a scroll manager. */
export function createScrollManager(options: ScrollManagerOptions = {}): ScrollManager {
  const positions = new Map<number, ScrollPosition>();
  let page: WindowTarget | undefined;
  const target = (): ScrollTarget => options.target ?? (page ??= windowTarget());
  let attached: RouterHistory | undefined;
  // The goal still being aimed at, whether the last try reached it, where
  // that left the page, and how to give up.
  let aiming: { readonly goal: Goal; reached: boolean; last: ScrollPosition; stop(): void } | undefined;
  // The positions this page load saved by entryKey(), undefined for one to
  // forget, and the current entry's key. Set while they are kept for later page loads.
  let kept: { readonly saved: Map<string, ScrollPosition | undefined>; key: string } | undefined;

  const loading = (): boolean =>
    (attached !== undefined && viewsLoading(attached) === true) || (page !== undefined && globalWindow().document.readyState !== "complete");

  // Whether something other than the manager scrolled since `last`. A page
  // that got shorter, as when a fallback replaces it, moves the offset to its end.
  function scrolledAway(last: ScrollPosition): boolean {
    const now = target().get();
    if (same(now, last)) return false;
    return !(now.y < last.y && page?.atEnd() === true);
  }

  // Scrolls to `goal`, and says whether that worked.
  function tryGoal(goal: Goal): boolean {
    if (typeof goal === "string") return target().scrollToId(goal);
    target().set(goal);
    return near(target().get(), goal);
  }

  // Scrolls to `goal`, and keeps at it until the page has settled there.
  // `replaced` says a view is about to replace the page, whose own element
  // with the goal's id doesn't count.
  function aim(goal: Goal, replaced = false): void {
    const element = (): object | null | undefined => (typeof goal === "string" ? page?.element(goal) : undefined);
    const old = replaced ? element() : undefined;
    const release = page?.steady();
    // An element with a scrollbar of its own scrolls without moving the window.
    const ignore = page?.onInput(() => own.stop());
    const deadline = Date.now() + AIM_MS;
    let cancel: (() => void) | undefined;
    const own = {
      goal,
      reached: false,
      last: TOP,
      stop() {
        if (aiming !== own) return;
        aiming = undefined;
        cancel?.();
        ignore?.();
        release?.();
      },
    };
    aiming = own;
    const attempt = (): void => {
      const stale = old != null && loading() && element() === old;
      own.reached = !stale && tryGoal(goal);
      own.last = target().get();
    };
    // The view hears of the navigation after the manager, so it isn't loading
    // yet, and the page showing isn't the one to look at.
    if (!replaced) attempt();
    // Without its target yet, the page starts at the top.
    if (typeof goal === "string" && !own.reached && !same(target().get(), TOP)) {
      target().set(TOP);
      own.last = target().get();
    }
    let settledAt: number | undefined;
    let frames = 0;
    const retry = (): void => {
      if (scrolledAway(own.last)) return own.stop();
      // Frames can pause in a hidden tab while the page finishes loading.
      attempt();
      if (Date.now() > deadline) return own.stop();
      frames = own.reached ? frames + 1 : 0;
      if (loading()) {
        settledAt = undefined;
        frames = 0;
      } else {
        settledAt ??= Date.now();
        if (frames >= SETTLE_FRAMES || Date.now() - settledAt > SETTLE_MS) return own.stop();
      }
      cancel = nextFrame(retry);
    };
    cancel = nextFrame(retry);
  }

  // The offset to save for the entry on screen. A goal not reached yet stands
  // for the offset, and a `#hash` one leaves none, so coming back aims again.
  function leaving(): ScrollPosition | undefined {
    if (aiming === undefined || scrolledAway(aiming.last)) return target().get();
    if (typeof aiming.goal !== "string") return aiming.goal;
    return aiming.reached ? aiming.last : undefined;
  }

  function savePosition(idx: number, position: ScrollPosition | undefined): void {
    if (position === undefined) positions.delete(idx);
    else positions.set(idx, position);
  }

  function keepPosition(own: NonNullable<typeof kept>, position: ScrollPosition | undefined): void {
    // Deleted first, so the newest entries are last.
    own.saved.delete(own.key);
    own.saved.set(own.key, position);
  }

  function keptPosition({ saved, key }: NonNullable<typeof kept>): ScrollPosition | undefined {
    return saved.has(key) ? saved.get(key) : readStored(globalWindow()).get(key);
  }

  function scroll({ action, location, previous }: HistoryUpdate): void {
    if (action === "replace") return;
    if (action === "pop") {
      const saved = positions.get(location.idx) ?? (kept && keptPosition(kept));
      if (saved !== undefined) return aim(saved);
      // Another manager on this history may have restored an earlier page load.
      if (options.target === undefined && attached !== undefined && kept === undefined && keptHistories.has(attached)) return;
    }
    if (location.hash.length <= 1) return target().set(TOP);
    const id = decodeHash(location.hash);
    // The page still showing may have an element with the same id. Skip it
    // when a view is about to replace that page. A new search, such as a
    // drawer's, keeps the page, but may still load rows above the target.
    const viewed = attached !== undefined && viewsLoading(attached) !== undefined;
    const replaced = viewed && location.pathname !== previous.pathname;
    if (!replaced && target().scrollToId(id)) {
      if (viewed && location.search !== previous.search) aim(id);
      return;
    }
    aim(id, replaced);
  }

  function handle(update: HistoryUpdate): void {
    const { action, location, previous } = update;
    const position = leaving();
    savePosition(previous.idx, position);
    if (kept !== undefined) {
      keepPosition(kept, position);
      kept.key = entryKey(globalWindow(), location.idx);
    }
    // A page that writes its search params as it mounts is still on its way to the goal.
    if (action !== "replace" || location.pathname !== previous.pathname) aiming?.stop();
    // The entries ahead of a push are gone, and their positions with them.
    if (action === "push") {
      for (const idx of positions.keys()) {
        if (idx >= location.idx) positions.delete(idx);
      }
    }
    if (!options.disabled && (options.shouldScroll?.(update) ?? true)) scroll(update);
    options.onNavigate?.(update);
  }

  // Keeps positions across page loads, and restores the current entry's.
  // Returns a function that stops it.
  function keep(win: ScrollWindow, history: RouterHistory): () => void {
    const own = (kept = { saved: new Map<string, ScrollPosition | undefined>(), key: entryKey(win, history.location().idx) });
    keptHistories.add(history);
    const store = (): void => {
      keepPosition(own, leaving());
      // Read again: another document in this tab, such as a frame, may have written since.
      const stored = readStored(win);
      for (const [key, position] of own.saved) {
        stored.delete(key);
        if (position !== undefined) stored.set(key, position);
      }
      writeStored(win, stored);
    };
    win.addEventListener("pagehide", store);
    // A phone can drop a tab in the background without a pagehide.
    win.document.addEventListener("visibilitychange", store);

    // `location.replace()`, or a link to the page's own URL, loads a new page
    // into an old entry, whose position isn't this page's.
    const type = win.performance.getEntriesByType?.("navigation")[0]?.type;
    if (type === "navigate") own.saved.set(own.key, undefined);
    const saved = keptPosition(own);
    const now = target().get();
    // A reload that came before the page got to its `#hash` target saved no
    // position, and the browser puts the old offset back instead of aiming.
    if (saved === undefined && type === "reload" && win.location.hash.length > 1 && same(now, TOP)) aim(decodeHash(win.location.hash));
    if (saved !== undefined) {
      // Anywhere else, the user has scrolled since the HTML arrived.
      if (same(now, TOP) || near(now, saved) || win.location.hash.length > 1 || page?.atEnd() === true) aim(saved);
    }
    return () => {
      store();
      win.removeEventListener("pagehide", store);
      win.document.removeEventListener("visibilitychange", store);
      keptHistories.delete(history);
      kept = undefined;
    };
  }

  return {
    save: (idx) => savePosition(idx, leaving()),
    position: (idx) => positions.get(idx),
    handle,
    attach(history) {
      attached = history;
      const release = options.target === undefined ? takeOver(globalWindow()) : undefined;
      const keeps = release !== undefined && options.disabled !== true && browserHistories.has(history) && !keptHistories.has(history);
      const stopKeeping = keeps ? keep(globalWindow(), history) : undefined;
      const stop = history.listen(handle);
      return () => {
        stop();
        stopKeeping?.();
        aiming?.stop();
        release?.();
        attached = undefined;
      };
    },
  };
}
