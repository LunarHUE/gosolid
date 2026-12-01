import type { HistoryUpdate, RouterHistory } from "./history.js";

// Scroll positions are saved per history entry, keyed by its `__idx`. Back and
// Forward put the page back where the user left it; a push starts at the top,
// or at the `#hash` target; a replace, such as a filter change written to the
// search params, leaves the page where it is. Like history.ts, nothing touches `window` until a
// scroll manager is used.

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
   * browser's own scroll restoration. Returns a function that undoes both.
   */
  attach(history: RouterHistory): () => void;
}

// The parts of `window` the default target uses. Named here instead of taken
// from the DOM lib, like HistoryWindow.
interface ScrollWindow {
  readonly scrollX: number;
  readonly scrollY: number;
  scrollTo(x: number, y: number): void;
  readonly document: { getElementById(id: string): { scrollIntoView(): void } | null };
  readonly history: { scrollRestoration: "auto" | "manual" };
}

function isScrollWindow(value: unknown): value is ScrollWindow {
  return typeof value === "object" && value !== null && "scrollTo" in value && "document" in value;
}

function globalWindow(): ScrollWindow {
  const win: unknown = Reflect.get(globalThis, "window");
  if (!isScrollWindow(win)) throw new Error("solidgo: the default scroll target needs a window");
  return win;
}

function windowTarget(): ScrollTarget {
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
  };
}

function decodeHash(hash: string): string {
  const id = hash.slice(1);
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

/** Creates a scroll manager. */
export function createScrollManager(options: ScrollManagerOptions = {}): ScrollManager {
  const positions = new Map<number, ScrollPosition>();
  let resolved: ScrollTarget | undefined = options.target;
  const target = (): ScrollTarget => (resolved ??= windowTarget());

  function save(idx: number): void {
    positions.set(idx, target().get());
  }

  function scroll(update: HistoryUpdate): void {
    const { action, location } = update;
    if (action === "replace") return;
    if (action === "pop") {
      const saved = positions.get(location.idx);
      if (saved !== undefined) {
        target().set(saved);
        return;
      }
    }
    if (location.hash.length > 1 && target().scrollToId(decodeHash(location.hash))) return;
    target().set({ x: 0, y: 0 });
  }

  function handle(update: HistoryUpdate): void {
    save(update.previous.idx);
    // The entries ahead of a push are gone, and their positions with them.
    if (update.action === "push") {
      for (const idx of positions.keys()) {
        if (idx >= update.location.idx) positions.delete(idx);
      }
    }
    if (!options.disabled && (options.shouldScroll?.(update) ?? true)) scroll(update);
    options.onNavigate?.(update);
  }

  return {
    save,
    position: (idx) => positions.get(idx),
    handle,
    attach(history) {
      const native = options.target === undefined ? globalWindow().history : undefined;
      const before = native?.scrollRestoration;
      if (native !== undefined) native.scrollRestoration = "manual";
      const stop = history.listen(handle);
      return () => {
        stop();
        if (native !== undefined && before !== undefined) native.scrollRestoration = before;
      };
    },
  };
}
