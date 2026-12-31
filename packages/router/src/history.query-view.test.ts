// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  type BeforeLeaveEvent,
  type BeforeLeaveListener,
  type HistoryLocation,
  type HistoryUpdate,
  type RouterHistory,
} from "./history.js";
import { serverLocations } from "./internal.js";

const hrefOf = (location: Pick<HistoryLocation, "pathname" | "search" | "hash">): string => location.pathname + location.search + location.hash;

const block: BeforeLeaveListener = (event) => event.preventDefault();

describe("createQueryViewHistory", () => {
  it("reads the view's entry from the param, with its own query and hash", () => {
    const parent = createMemoryHistory(["/list?q=a+b&p=/machines/m1%3Ftab%3Dlogs%23top"]);
    const view = createQueryViewHistory(parent, "p");
    expect(view.path()).toBe("/machines/m1?tab=logs#top");
    expect(view.closed()).toBe(false);
    expect(view.location()).toEqual({ pathname: "/machines/m1", search: "?tab=logs", hash: "#top", state: undefined, idx: 0 });
  });

  it("knows which parts of its entry the server gets", () => {
    window.history.replaceState({ __idx: 1, usr: "saved" }, "", "/list?p=/a%23cpu#top");
    const parent = createBrowserHistory();
    const view = createQueryViewHistory(parent, "p");
    expect(serverLocations.get(parent)?.(parent.location())).toMatchObject({ pathname: "/list", hash: "", state: undefined });
    expect(serverLocations.get(view)?.(view.location())).toMatchObject({ pathname: "/a", hash: "#cpu", state: undefined });
    parent.dispose();
  });

  it("is closed without the param, and starts at / then", () => {
    const view = createQueryViewHistory(createMemoryHistory(["/list?q=1"]), "p");
    expect(view.path()).toBeUndefined();
    expect(view.closed()).toBe(true);
    expect(hrefOf(view.location())).toBe("/");
  });

  it.each([
    ["empty", ""],
    ["relative", "machines"],
    ["scheme-relative", "//evil.example"],
    ["absolute URL", "https://evil.example/x"],
    ["backslash", "/\\evil.example"],
    ["encoded backslash", "/%5Cevil.example"],
    ["encoded slash after the first", "/%2Fevil.example"],
    ["dot-dot segment", "/a/../admin"],
    ["encoded dot-dot", "/a/%2e%2E/admin"],
    ["control character", "/a\nb"],
    ["encoded control character", "/a%00b"],
    ["bad encoding", "/a%zz"],
  ])("ignores a %s value", (_, value) => {
    const view = createQueryViewHistory(createMemoryHistory([`/?p=${encodeURIComponent(value)}`]), "p");
    expect(view.path()).toBeUndefined();
    expect(view.closed()).toBe(true);
  });

  it("allows a dot-dot inside a segment and a query that isn't a path", () => {
    const view = createQueryViewHistory(createMemoryHistory([`/?p=${encodeURIComponent("/files/a..b?next=../x")}`]), "p");
    expect(view.path()).toBe("/files/a..b?next=../x");
  });

  it("pushes into the param, keeping the other params, their encoding and the hash", async () => {
    const parent = createMemoryHistory(["/list?q=a+b&tag=x%2Fy#top"]);
    const view = createQueryViewHistory(parent, "p");
    expect(await view.push("/machines/m1?tab=logs#cpu", { from: "test" })).toBe(true);
    expect(hrefOf(parent.location())).toBe("/list?q=a+b&tag=x%2Fy&p=/machines/m1%3Ftab%3Dlogs%23cpu#top");
    expect(parent.location().idx).toBe(1);
    expect(view.location()).toEqual({ pathname: "/machines/m1", search: "?tab=logs", hash: "#cpu", state: { from: "test" }, idx: 1 });
  });

  it("encodes characters a query value can't hold", () => {
    const view = createQueryViewHistory(createMemoryHistory(["/"]), "p");
    const path = "/s/a%20b+c&d=e?q=100%25#h";
    expect(view.href(path)).toBe("/?p=/s/a%2520b%2Bc%26d%3De%3Fq%3D100%2525%23h");
    expect(createQueryViewHistory(createMemoryHistory([view.href(path)]), "p").path()).toBe(path);
  });

  it("replaces every copy of the param, in place of none", async () => {
    const parent = createMemoryHistory(["/?p=/a&x=1&p=/b"]);
    const view = createQueryViewHistory(parent, "p");
    expect(view.path()).toBe("/a");
    await view.replace("/c");
    expect(hrefOf(parent.location())).toBe("/?x=1&p=/c");
    expect(parent.location().idx).toBe(0);
  });

  it("resolves a relative path, a query or a hash against the view's path", async () => {
    const parent = createMemoryHistory(["/?p=/machines/m1%3Ftab%3Dlogs"]);
    const view = createQueryViewHistory(parent, "p");
    expect(view.href("m2")).toBe("/?p=/machines/m2");
    expect(view.href("?tab=cpu")).toBe("/?p=/machines/m1%3Ftab%3Dcpu");
    expect(view.href("#top")).toBe("/?p=/machines/m1%3Ftab%3Dlogs%23top");
    await view.push("../alerts/a1");
    expect(view.path()).toBe("/alerts/a1");
  });

  it("refuses to push a path it wouldn't read back", async () => {
    const parent = createMemoryHistory(["/"]);
    const view = createQueryViewHistory(parent, "p");
    await expect(view.push("//evil.example")).rejects.toThrow("gosolid[GS511]");
    expect(() => view.href("/a\\b")).toThrow("gosolid[GS511]");
    expect(hrefOf(parent.location())).toBe("/");
  });

  it("closes by taking the param off, and does nothing when closed already", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1&q=1#top"]);
    const view = createQueryViewHistory(parent, "p");
    expect(await view.close()).toBe(true);
    expect(hrefOf(parent.location())).toBe("/list?q=1#top");
    expect(parent.location().idx).toBe(1);
    expect(view.closed()).toBe(true);
    expect(await view.close()).toBe(true);
    expect(parent.location().idx).toBe(1);

    await view.push("/machines/m2");
    expect(await view.close({ replace: true, state: "closed" })).toBe(true);
    expect(parent.location()).toMatchObject({ search: "?q=1", idx: 2, state: "closed" });
  });

  it("leaves a lone param's ? out when closing", async () => {
    const parent = createMemoryHistory(["/list?p=/a"]);
    await createQueryViewHistory(parent, "p").close();
    expect(hrefOf(parent.location())).toBe("/list");
  });

  it("works with a param name that needs encoding", async () => {
    const parent = createMemoryHistory(["/"]);
    const view = createQueryViewHistory(parent, "side view");
    await view.push("/a");
    expect(parent.location().search).toBe("?side%20view=/a");
    expect(view.path()).toBe("/a");
  });

  it("tells listeners when the view opens, moves or closes, and not when only the parent moves", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    const updates: HistoryUpdate[] = [];
    view.listen((update) => updates.push(update));

    await view.push("/machines/m1");
    await parent.push("/list?page=2&p=/machines/m1");
    await view.push("/machines/m2");
    await view.close();
    await parent.push("/other");

    expect(updates.map((u) => [u.action, hrefOf(u.previous), hrefOf(u.location), u.delta])).toEqual([
      ["push", "/machines/m1", "/machines/m1", 1],
      ["push", "/machines/m1", "/machines/m2", 1],
      ["push", "/machines/m2", "/machines/m2", 1],
    ]);
  });

  it("follows Back and Forward of the parent", () => {
    const parent = createMemoryHistory(["/list", "/list?p=/machines/m1", "/list?p=/machines/m2"]);
    const view = createQueryViewHistory(parent, "p");
    const seen: string[] = [];
    view.listen((update) => seen.push(`${update.action} ${update.delta} ${view.closed() ? "closed" : hrefOf(update.location)}`));

    view.go(-1);
    parent.go(-1);
    view.go(2);
    expect(seen).toEqual(["pop -1 /machines/m1", "pop -1 closed", "pop 2 /machines/m2"]);
  });

  it("runs leave listeners when the open view moves or closes, but not when it opens or keeps its path", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    const events: BeforeLeaveEvent[] = [];
    view.beforeLeave((event) => {
      events.push(event);
    });

    await view.push("/machines/m1");
    await parent.push("/list?p=/machines/m1&page=2");
    await view.push("/machines/m2");
    await view.close();
    await parent.push("/other");

    expect(events.map((e) => [hrefOf(e.previous), hrefOf(e.location)])).toEqual([
      ["/machines/m1", "/machines/m2"],
      ["/machines/m2", "/machines/m2"],
    ]);
    // A close names the entry it leaves as both ends.
    expect(events[1]?.location).toBe(events[1]?.previous);
  });

  it("blocks a move or a close when a listener calls preventDefault", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const view = createQueryViewHistory(parent, "p");
    const stop = view.beforeLeave(block);

    expect(await view.push("/machines/m2")).toBe(false);
    expect(await view.close()).toBe(false);
    expect(await parent.push("/other")).toBe(false);
    expect(await parent.push("/list?p=/machines/m1&page=2")).toBe(true);
    expect(view.path()).toBe("/machines/m1");

    stop();
    expect(await view.close()).toBe(true);
  });

  it("keeps the view open when a listener blocks a Back that would close it", async () => {
    const parent = createMemoryHistory(["/list", "/list?p=/machines/m1"]);
    const view = createQueryViewHistory(parent, "p");
    view.beforeLeave(block);
    parent.go(-1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.path()).toBe("/machines/m1");
  });

  it("runs a deprecated guardLeave guard the same way", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const view = createQueryViewHistory(parent, "p");
    const guard = vi.fn<(update: HistoryUpdate) => boolean>((update) => hrefOf(update.location) !== "/machines/m2");
    view.guardLeave(guard);
    expect(await view.push("/machines/m2")).toBe(false);
    expect(await view.push("/machines/m3")).toBe(true);
    expect(guard).toHaveBeenCalledTimes(2);
  });

  it("removes only what it added to the parent on dispose", async () => {
    const parent = createMemoryHistory(["/list?p=/machines/m1"]);
    const view = createQueryViewHistory(parent, "p");
    const own = vi.fn<(update: HistoryUpdate) => void>();
    parent.listen(own);
    const heard = vi.fn<(update: HistoryUpdate) => void>();
    view.listen(heard);
    view.beforeLeave(block);
    view.dispose();

    expect(await view.push("/machines/m2")).toBe(true);
    expect(heard).not.toHaveBeenCalled();
    expect(own).toHaveBeenCalledTimes(1);
  });

  it("removes a listener on its own stop function", async () => {
    const parent = createMemoryHistory(["/"]);
    const view = createQueryViewHistory(parent, "p");
    const heard = vi.fn<(update: HistoryUpdate) => void>();
    view.listen(heard)();
    await view.push("/a");
    expect(heard).not.toHaveBeenCalled();
  });
});

// jsdom runs history traversal on a later task, like a browser.
function nextPop(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
}

function beforeUnloadBlocked(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("canGoBack of a query view", () => {
  it("is false on the entry that opened the view, and true after a push inside it until Back", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/a");
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/b");
    expect(view.canGoBack?.()).toBe(true);
    await view.replace("/c");
    expect(view.canGoBack?.()).toBe(true);
    view.go(-1);
    expect(view.path()).toBe("/a");
    expect(view.canGoBack?.()).toBe(false);
    view.go(1);
    expect(view.canGoBack?.()).toBe(true);
  });

  it("knows nothing before a view that a direct load opened", async () => {
    const parent = createMemoryHistory(["/list?p=/a", "/list?p=/b"]);
    const view = createQueryViewHistory(parent, "p");
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/c");
    expect(view.canGoBack?.()).toBe(true);
  });

  it.each([false, true])("starts over when the view closes and opens again, with replace %s", async (replace) => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    await view.push("/a");
    await view.push("/b");
    await view.close({ replace });
    expect(view.canGoBack?.()).toBe(false);
    await (replace ? view.replace("/c") : view.push("/c"));
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/d");
    expect(view.canGoBack?.()).toBe(true);
  });

  it("is true again after Back reopens the view on an entry with one before it", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    await view.push("/a");
    await view.push("/b");
    await view.close();
    view.go(-1);
    expect(view.path()).toBe("/b");
    expect(view.canGoBack?.()).toBe(true);
  });

  it("is false where Back would move only the page", async () => {
    const parent = createMemoryHistory(["/list"]);
    const view = createQueryViewHistory(parent, "p");
    await view.push("/a");
    await view.push("/b");
    await parent.push("/other?p=/b");
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/c");
    expect(view.canGoBack?.()).toBe(true);
  });
});

describe("createQueryViewHistory over the browser history", () => {
  let parent: RouterHistory | undefined;

  afterEach(() => {
    parent?.dispose();
    window.history.replaceState(null, "", "/");
  });

  it("writes the param to the address bar and follows Back and Forward", async () => {
    window.history.replaceState(null, "", "/list?q=1#top");
    parent = createBrowserHistory();
    const view = createQueryViewHistory(parent, "p");
    const seen: string[] = [];
    view.listen(() => seen.push(view.path() ?? "closed"));

    await view.push("/machines/m1");
    expect(window.location.pathname + window.location.search + window.location.hash).toBe("/list?q=1&p=/machines/m1#top");

    const back = nextPop();
    window.history.back();
    await back;
    expect(view.closed()).toBe(true);

    const forward = nextPop();
    window.history.forward();
    await forward;
    expect(view.path()).toBe("/machines/m1");
    expect(seen).toEqual(["/machines/m1", "closed", "/machines/m1"]);
  });

  it("forgets the entries before a reload", async () => {
    window.history.replaceState(null, "", "/list");
    parent = createBrowserHistory();
    const before = createQueryViewHistory(parent, "p");
    await before.push("/a");
    await before.push("/b");
    expect(before.canGoBack?.()).toBe(true);
    parent.dispose();

    parent = createBrowserHistory();
    const view = createQueryViewHistory(parent, "p");
    expect(view.path()).toBe("/b");
    expect(view.canGoBack?.()).toBe(false);
    await view.push("/c");
    expect(view.canGoBack?.()).toBe(true);
  });

  it("asks before the tab closes only while the view is open and its listener's when says so", async () => {
    window.history.replaceState(null, "", "/list");
    parent = createBrowserHistory();
    const view = createQueryViewHistory(parent, "p");
    let dirty = true;
    const stop = view.beforeLeave(() => undefined, { when: () => dirty });
    expect(beforeUnloadBlocked()).toBe(false);

    await view.push("/form");
    expect(beforeUnloadBlocked()).toBe(true);
    dirty = false;
    expect(beforeUnloadBlocked()).toBe(false);

    dirty = true;
    stop();
    expect(beforeUnloadBlocked()).toBe(false);
  });
});
