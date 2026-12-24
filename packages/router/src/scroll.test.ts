// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserHistory, createMemoryHistory, createQueryViewHistory, type HistoryUpdate } from "./history.js";
import { trackView } from "./internal.js";
import { createScrollManager, type OnNavigate, type ScrollManagerOptions, type ScrollPosition, type ScrollTarget } from "./scroll.js";

function fakeTarget(ids: readonly string[] = []) {
  let current: ScrollPosition = { x: 0, y: 0 };
  const scrolledTo: string[] = [];
  const target: ScrollTarget = {
    get: () => current,
    set(position) {
      current = position;
    },
    scrollToId(id) {
      if (!ids.includes(id)) return false;
      scrolledTo.push(id);
      current = { x: 0, y: 999 };
      return true;
    },
  };
  return {
    target,
    scrolledTo,
    at: () => current,
    scrollBy(position: ScrollPosition) {
      current = position;
    },
  };
}

describe("createScrollManager", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves the position of the entry it leaves and restores it on Back and Forward", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/"]);
    const scroll = createScrollManager({ target: page.target });
    scroll.attach(history);

    page.scrollBy({ x: 0, y: 400 });
    await history.push("/a");
    expect(scroll.position(0)).toEqual({ x: 0, y: 400 });
    expect(page.at()).toEqual({ x: 0, y: 0 });

    page.scrollBy({ x: 10, y: 250 });
    history.go(-1);
    expect(scroll.position(1)).toEqual({ x: 10, y: 250 });
    expect(page.at()).toEqual({ x: 0, y: 400 });

    history.go(1);
    expect(page.at()).toEqual({ x: 10, y: 250 });
  });

  it("keeps restoring on Back until the page is long enough", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "Date"] });
    try {
      // A page that can scroll to `max` at most, like a window.
      let max = 2000;
      let current: ScrollPosition = { x: 0, y: 0 };
      const clamp = (position: ScrollPosition): ScrollPosition => ({ x: position.x, y: Math.min(position.y, max) });
      const target: ScrollTarget = { get: () => current, set: (position) => (current = clamp(position)), scrollToId: () => false };
      const history = createMemoryHistory(["/"]);
      createScrollManager({ target }).attach(history);

      current = { x: 0, y: 1500 };
      await history.push("/short");
      // The short page is showing when Back starts, and the list renders later.
      max = 100;
      history.go(-1);
      expect(current).toEqual({ x: 0, y: 100 });
      max = 2000;
      vi.advanceTimersByTime(20);
      expect(current).toEqual({ x: 0, y: 1500 });

      // The user scrolling while it waits wins.
      await history.push("/short");
      max = 100;
      history.go(-1);
      current = { x: 0, y: 40 };
      max = 2000;
      vi.advanceTimersByTime(100);
      expect(current).toEqual({ x: 0, y: 40 });

      // It gives up after a second.
      current = { x: 0, y: 1500 };
      await history.push("/short");
      max = 100;
      history.go(-1);
      vi.advanceTimersByTime(1100);
      max = 2000;
      vi.advanceTimersByTime(100);
      expect(current).toEqual({ x: 0, y: 100 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("forgets the positions of entries a push dropped", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/", "/a", "/b"]);
    const scroll = createScrollManager({ target: page.target });
    scroll.attach(history);

    page.scrollBy({ x: 0, y: 300 });
    history.go(-1);
    expect(scroll.position(2)).toEqual({ x: 0, y: 300 });
    await history.push("/c");
    expect(scroll.position(2)).toBeUndefined();
    expect(scroll.position(1)).toBeDefined();
  });

  it("scrolls to the #hash target on push, and to the top when there is none", async () => {
    const page = fakeTarget(["install steps"]);
    const history = createMemoryHistory(["/"]);
    createScrollManager({ target: page.target }).attach(history);

    await history.push("/docs#install%20steps");
    expect(page.scrolledTo).toEqual(["install steps"]);
    expect(page.at()).toEqual({ x: 0, y: 999 });

    await history.push("/docs#missing");
    expect(page.at()).toEqual({ x: 0, y: 0 });
  });

  it("uses the #hash on a pop with nothing saved", () => {
    const page = fakeTarget(["faq"]);
    const history = createMemoryHistory(["/help#faq", "/"]);
    createScrollManager({ target: page.target }).attach(history);
    history.go(-1);
    expect(page.scrolledTo).toEqual(["faq"]);
  });

  it("leaves the scroll alone on replace", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/list"]);
    createScrollManager({ target: page.target }).attach(history);
    page.scrollBy({ x: 0, y: 120 });
    await history.replace("/list?sort=name");
    expect(page.at()).toEqual({ x: 0, y: 120 });
  });

  it("never scrolls a disabled view but still saves and reports", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/"]);
    const onNavigate = vi.fn<OnNavigate>();
    const scroll = createScrollManager({ target: page.target, disabled: true, onNavigate });
    scroll.attach(history);

    page.scrollBy({ x: 0, y: 640 });
    await history.push("/machines/m1");
    expect(page.at()).toEqual({ x: 0, y: 640 });
    expect(scroll.position(0)).toEqual({ x: 0, y: 640 });
    expect(onNavigate).toHaveBeenCalledWith(expect.objectContaining({ action: "push" }));
  });

  it("asks shouldScroll per navigation, so a peek opening keeps the page in place", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/machines"]);
    const shouldScroll = vi.fn<(update: HistoryUpdate) => boolean>((update) => !update.location.search.includes("p="));
    createScrollManager({ target: page.target, shouldScroll }).attach(history);

    page.scrollBy({ x: 0, y: 800 });
    await history.push("/machines?p=/machines/m1");
    expect(page.at()).toEqual({ x: 0, y: 800 });
    history.go(-1);
    expect(page.at()).toEqual({ x: 0, y: 800 });
    await history.push("/settings");
    expect(page.at()).toEqual({ x: 0, y: 0 });
    expect(shouldScroll).toHaveBeenCalledTimes(3);
  });

  it("calls onNavigate after scrolling", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/"]);
    const seen: ScrollPosition[] = [];
    createScrollManager({ target: page.target, onNavigate: () => seen.push(page.at()) }).attach(history);
    page.scrollBy({ x: 0, y: 50 });
    await history.push("/a");
    expect(seen).toEqual([{ x: 0, y: 0 }]);
  });

  it("stops when detached", async () => {
    const page = fakeTarget();
    const history = createMemoryHistory(["/"]);
    const detach = createScrollManager({ target: page.target }).attach(history);
    detach();
    page.scrollBy({ x: 0, y: 70 });
    await history.push("/a");
    expect(page.at()).toEqual({ x: 0, y: 70 });
  });

  it("drives the window by default and turns off the browser's own restoration", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    Object.defineProperty(window, "scrollY", { value: 300, configurable: true });
    const heading = document.createElement("h2");
    heading.id = "usage";
    const scrollIntoView = vi.fn<() => void>();
    heading.scrollIntoView = scrollIntoView;
    document.body.append(heading);
    window.history.scrollRestoration = "auto";

    const history = createMemoryHistory(["/"]);
    const scroll = createScrollManager();
    const detach = scroll.attach(history);
    expect(window.history.scrollRestoration).toBe("manual");

    await history.push("/a");
    expect(scroll.position(0)).toEqual({ x: 0, y: 300 });
    expect(scrollTo).toHaveBeenLastCalledWith(0, 0);

    await history.push("/a#usage");
    expect(scrollIntoView).toHaveBeenCalledOnce();

    history.go(-2);
    expect(scrollTo).toHaveBeenLastCalledWith(0, 300);

    detach();
    expect(window.history.scrollRestoration).toBe("auto");
    heading.remove();
  });
});

// A page that can scroll to `max` at most, like a window, and the ids on it.
function loadingPage() {
  const page = { max: 2000, ids: new Map<string, number>(), at: { x: 0, y: 0 }, loading: false };
  const set = ({ x, y }: ScrollPosition): void => {
    page.at = { x, y: Math.min(y, page.max) };
  };
  const target: ScrollTarget = {
    get: () => page.at,
    set,
    scrollToId(id) {
      const y = page.ids.get(id);
      if (y !== undefined) set({ x: 0, y });
      return y !== undefined;
    },
  };
  const history = createMemoryHistory(["/list"]);
  const untrack = trackView(history, () => page.loading);
  const scroll = createScrollManager({ target });
  scroll.attach(history);
  return { page, history, scroll, untrack };
}

describe("createScrollManager while a view loads", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("tries once when a background tab resumes after the deadline", async () => {
    const { page, history } = loadingPage();
    page.at = { x: 0, y: 1500 };
    await history.push("/short");
    Object.assign(page, { max: 100, loading: true });
    history.go(-1);
    vi.setSystemTime(Date.now() + 60_000);
    Object.assign(page, { max: 2000, loading: false });
    vi.advanceTimersByTime(20);
    expect(page.at.y).toBe(1500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("waits for a view that takes longer than a second", async () => {
    const { page, history } = loadingPage();
    page.at = { x: 0, y: 1500 };
    await history.push("/short");
    Object.assign(page, { max: 100, loading: true });
    history.go(-1);
    vi.advanceTimersByTime(5000);
    expect(page.at.y).toBe(100);
    Object.assign(page, { max: 2000, loading: false });
    vi.advanceTimersByTime(20);
    expect(page.at.y).toBe(1500);
  });

  it("skips a #hash target of the page being replaced", async () => {
    const { page, history } = loadingPage();
    page.ids.set("install", 300);
    page.loading = true;
    await history.push("/docs#install");
    expect(page.at.y).toBe(0);
    page.ids.set("install", 1200);
    page.loading = false;
    vi.advanceTimersByTime(20);
    expect(page.at.y).toBe(1200);
    // It has let go by now, so the user can scroll.
    vi.advanceTimersByTime(200);
    page.at = { x: 0, y: 10 };
    vi.advanceTimersByTime(2000);
    expect(page.at.y).toBe(10);
  });

  it("saves the offset it is still aiming at when the user leaves first", async () => {
    const { page, history, scroll } = loadingPage();
    page.at = { x: 0, y: 1500 };
    await history.push("/short");
    Object.assign(page, { max: 100, loading: true });
    history.go(-1);
    vi.advanceTimersByTime(50);
    history.go(1);
    expect(scroll.position(0)).toEqual({ x: 0, y: 1500 });
  });

  it("keeps aiming when the page replaces its search params", async () => {
    const { page, history } = loadingPage();
    page.at = { x: 0, y: 1500 };
    await history.push("/short");
    Object.assign(page, { max: 100, loading: true });
    history.go(-1);
    await history.replace("/list?sort=name");
    Object.assign(page, { max: 2000, loading: false });
    vi.advanceTimersByTime(20);
    expect(page.at.y).toBe(1500);
  });

  it("starts at the target, not the top, when a push keeps the page and its hash", async () => {
    const { page, history } = loadingPage();
    page.ids.set("install", 1200);
    await history.push("/list#install");
    const seen: number[] = [];
    const { at } = page;
    let now = at;
    Object.defineProperty(page, "at", {
      get: () => now,
      set: (to: ScrollPosition) => {
        now = to;
        seen.push(to.y);
      },
    });
    await history.push("/list?p=/drawer#install");
    vi.advanceTimersByTime(100);
    expect(new Set(seen)).toEqual(new Set([1200]));
  });

  it("stops when detached", async () => {
    const page = { y: 0 };
    const target: ScrollTarget = { get: () => ({ x: 0, y: page.y }), set: () => undefined, scrollToId: () => false };
    const history = createMemoryHistory(["/a#later"]);
    const manager = createScrollManager({ target });
    const detach = manager.attach(history);
    await history.push("/b#later");
    expect(vi.getTimerCount()).toBe(1);
    detach();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/** Attaches a manager to a new browser history, as a page load does. */
function attach(options?: ScrollManagerOptions): () => void {
  const history = createBrowserHistory();
  const detach = createScrollManager(options).attach(history);
  return () => {
    detach();
    history.dispose();
  };
}
const stored = () => new Map<string, ScrollPosition>(JSON.parse(sessionStorage.getItem("gosolid:scroll") ?? "[]"));
const key = (name: string) => new KeyboardEvent("keydown", { key: name, bubbles: true });
const pointer = (type: string) => new Event(type, { bubbles: true });
const visit = (type: string) => vi.stubGlobal("performance", { getEntriesByType: () => [{ type }] });

/** Leaves the page at `y`, as a reload or a link to another document does. */
function leaveAt(y: number): void {
  const detach = attach();
  vi.stubGlobal("scrollY", y);
  window.dispatchEvent(new Event("pagehide"));
  detach();
  vi.stubGlobal("scrollY", 0);
}

describe("createScrollManager across page loads", () => {
  const scrollTo = vi.fn<(x: number, y: number) => void>();

  beforeEach(() => {
    scrollTo.mockReset().mockImplementation((_x, y) => void vi.stubGlobal("scrollY", y));
    vi.stubGlobal("scrollTo", scrollTo);
    vi.stubGlobal("scrollY", 0);
    vi.stubGlobal("navigation", { currentEntry: { key: "one" } });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    sessionStorage.clear();
    window.history.replaceState(null, "", "/");
  });

  it("restores the entry a reload comes back to, and no other", () => {
    leaveAt(600);
    vi.stubGlobal("navigation", { currentEntry: { key: "two" } });
    attach()();
    expect(scrollTo).not.toHaveBeenCalled();
    vi.stubGlobal("navigation", { currentEntry: { key: "one" } });
    attach()();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 600);
  });

  it("aims at the #hash after a reload that came before the page got there", () => {
    window.history.replaceState(null, "", "/items#details");
    const details = document.createElement("p");
    details.id = "details";
    const scrollIntoView = vi.fn<() => void>();
    details.scrollIntoView = scrollIntoView;
    document.body.append(details);
    // The entry's position is kept once there is one, and a click on a link aims by itself.
    visit("navigate");
    attach()();
    expect(scrollIntoView).not.toHaveBeenCalled();
    sessionStorage.clear();
    visit("reload");
    attach()();
    expect(scrollIntoView).toHaveBeenCalled();
    scrollIntoView.mockClear();
    leaveAt(600);
    attach()();
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 600);
    details.remove();
  });

  it("leaves the page alone if the user scrolled before it attached", () => {
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(5000);
    leaveAt(600);
    vi.stubGlobal("scrollY", 250);
    attach()();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("hands restoration to the browser while the document is away", () => {
    const detach = attach();
    window.dispatchEvent(new Event("pagehide"));
    expect(window.history.scrollRestoration).toBe("auto");
    window.dispatchEvent(new Event("pageshow"));
    expect(window.history.scrollRestoration).toBe("manual");
    detach();
  });

  it("puts the inline styles it changes back, once every manager is done", async () => {
    // jsdom doesn't know these properties, so this keeps them itself.
    const styles = new Map([["scroll-behavior", ["smooth", "important"]]]);
    // Only the methods the manager uses.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    vi.spyOn(document.documentElement, "style", "get").mockReturnValue({
      getPropertyValue: (name: string) => styles.get(name)?.[0] ?? "",
      getPropertyPriority: (name: string) => styles.get(name)?.[1] ?? "",
      setProperty: (name: string, value: string, priority = "") => void (value === "" ? styles.delete(name) : styles.set(name, [value, priority])),
    } as unknown as CSSStyleDeclaration);
    const history = createMemoryHistory(["/"]);
    const first = createScrollManager().attach(history);
    const second = createScrollManager().attach(history);
    await history.push("/docs#missing");
    expect(styles.get("scroll-behavior")).toEqual(["auto", "important"]);
    first();
    expect(styles.get("overflow-anchor")).toEqual(["none", "important"]);
    second();
    expect([...styles]).toEqual([["scroll-behavior", ["smooth", "important"]]]);
  });

  it("forgets the position when a new page takes over the entry", () => {
    leaveAt(600);
    visit("navigate");
    attach()();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(stored().get("one")).toEqual({ x: 0, y: 0 });
  });

  it("keeps the page's positions when other managers share the window", async () => {
    const history = createBrowserHistory();
    const managers = [
      createScrollManager().attach(history),
      createScrollManager({ disabled: true }).attach(createQueryViewHistory(history, "p")),
      createScrollManager().attach(createQueryViewHistory(history, "p")),
      createScrollManager().attach(history),
      createScrollManager({ disabled: true }).attach(history),
    ];
    vi.stubGlobal("scrollY", 600);
    // pushState moves currentEntry on before any listener hears of it.
    vi.stubGlobal("navigation", { currentEntry: { key: "two" } });
    await history.push("/article?p=/drawer");
    vi.stubGlobal("scrollY", 50);
    window.dispatchEvent(new Event("pagehide"));
    expect([...stored()]).toEqual([
      ["one", { x: 0, y: 600 }],
      ["two", { x: 0, y: 50 }],
    ]);
    for (const detach of managers) detach();
    history.dispose();
  });

  it("lets the first manager restore Back across page loads", () => {
    leaveAt(600);
    vi.stubGlobal("navigation", { currentEntry: { key: "two" } });
    window.history.replaceState({ __idx: 1 }, "", "/article");
    const history = createBrowserHistory();
    const first = createScrollManager().attach(history);
    const second = createScrollManager().attach(history);
    try {
      vi.stubGlobal("navigation", { currentEntry: { key: "one" } });
      window.history.replaceState({ __idx: 0 }, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate", { state: window.history.state }));
      expect(window.scrollY).toBe(600);
    } finally {
      second();
      first();
      history.dispose();
    }
  });

  it("evicts the entries saved longest ago", () => {
    const old = Array.from({ length: 200 }, (_, i) => [i === 0 ? "one" : `old ${i}`, { x: 0, y: i }]);
    sessionStorage.setItem("gosolid:scroll", JSON.stringify(old));
    leaveAt(600);
    vi.stubGlobal("navigation", { currentEntry: { key: "two" } });
    leaveAt(700);
    expect(stored().size).toBe(200);
    expect(stored().get("one")).toEqual({ x: 0, y: 600 });
    expect(stored().get("two")).toEqual({ x: 0, y: 700 });
    expect(stored().has("old 1")).toBe(false);
  });

  it("stops for the user's input, though the window didn't move", async () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "setTimeout", "clearTimeout", "Date"] });
    try {
      const history = createMemoryHistory(["/"]);
      let page = 0;
      const detach = createScrollManager().attach(history);
      const waitsAfter = async (...events: readonly Event[]): Promise<boolean> => {
        await history.push(`/${(page += 1)}#missing`);
        for (const event of events) document.body.dispatchEvent(event);
        return vi.getTimerCount() > 0;
      };
      const scrolled = new Event("scroll");
      expect(await waitsAfter(new Event("wheel", { bubbles: true }))).toBe(false);
      expect(await waitsAfter(new Event("touchmove", { bubbles: true }))).toBe(false);
      expect(await waitsAfter(key("PageDown"))).toBe(false);
      // Dragging a scrollbar.
      expect(await waitsAfter(pointer("pointerdown"), scrolled)).toBe(false);
      // A click, the manager's own scrolling, and Alt+Left.
      expect(await waitsAfter(pointer("pointerdown"), pointer("pointerup"), scrolled)).toBe(true);
      expect(await waitsAfter(key("Alt"), key("ArrowLeft"))).toBe(true);
      // A load that never ends.
      const untrack = trackView(history, () => true);
      expect(await waitsAfter()).toBe(true);
      vi.advanceTimersByTime(31_000);
      expect(vi.getTimerCount()).toBe(0);
      untrack();
      detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it("tells entries apart by index and URL without the Navigation API", () => {
    vi.stubGlobal("navigation", undefined);
    window.history.replaceState(null, "", "/reset?token=secret#hidden");
    visit("reload");
    leaveAt(600);
    expect(sessionStorage.getItem("gosolid:scroll")).not.toMatch(/reset|secret|hidden/);
    window.history.replaceState(window.history.state, "", "/other");
    attach()();
    expect(scrollTo).not.toHaveBeenCalled();
    window.history.replaceState(window.history.state, "", "/reset?token=secret#hidden");
    attach()();
    expect(scrollTo).toHaveBeenLastCalledWith(0, 600);
  });

  it("ignores storage that is broken or blocked", () => {
    sessionStorage.setItem("gosolid:scroll", '[["one",{"x":0}],7]');
    attach()();
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    leaveAt(600);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
