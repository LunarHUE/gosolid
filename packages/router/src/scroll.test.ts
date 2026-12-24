// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMemoryHistory, type HistoryUpdate } from "./history.js";
import { trackView } from "./internal.js";
import { createScrollManager, type OnNavigate, type ScrollPosition, type ScrollTarget } from "./scroll.js";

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

const attach = () => createScrollManager().attach(createMemoryHistory(["/list"]));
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

  it("puts the styles it changes back", () => {
    leaveAt(600);
    const { style } = document.documentElement;
    style.setProperty("scroll-behavior", "smooth");
    const detach = attach();
    detach();
    expect(style.getPropertyValue("scroll-behavior")).not.toBe("auto");
    style.removeProperty("scroll-behavior");
  });

  it("tells entries apart by index and URL without the Navigation API", () => {
    vi.stubGlobal("navigation", undefined);
    visit("reload");
    leaveAt(600);
    visit("navigate");
    attach()();
    expect(scrollTo).not.toHaveBeenCalled();
    visit("reload");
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
