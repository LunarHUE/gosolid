// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrowserHistory, createMemoryHistory, type HistoryUpdate, type LeaveGuard, type RouterHistory } from "./history.js";

// jsdom runs history traversal on a later task, like a browser.
function nextPop(): Promise<void> {
  return new Promise((resolve) => {
    window.addEventListener("popstate", () => resolve(), { once: true });
  });
}

function deferred<T>() {
  const settle: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => {
    settle.resolve = resolve;
  });
  return { promise, resolve: (value: T) => settle.resolve?.(value) };
}

function beforeUnloadBlocked(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("createBrowserHistory", () => {
  let history: RouterHistory;
  let updates: HistoryUpdate[];

  beforeEach(() => {
    window.history.replaceState({ from: "app" }, "", "/start");
    history = createBrowserHistory();
    updates = [];
    history.listen((update) => updates.push(update));
  });

  afterEach(() => {
    history.dispose();
    vi.restoreAllMocks();
  });

  it("stamps __idx 0 on start and keeps the state that was there", () => {
    expect(window.history.state).toEqual({ __idx: 0, usr: { from: "app" } });
    expect(history.location()).toEqual({ pathname: "/start", search: "", hash: "", state: { from: "app" }, idx: 0 });
  });

  it("picks up an __idx already in the state, as after a reload", () => {
    history.dispose();
    window.history.replaceState({ __idx: 7, usr: "kept" }, "", "/reloaded");
    history = createBrowserHistory();
    expect(history.location()).toMatchObject({ pathname: "/reloaded", state: "kept", idx: 7 });
  });

  it("adds one to __idx on push and keeps it on replace", async () => {
    await expect(history.push("/a?x=1#top", { n: 1 })).resolves.toBe(true);
    expect(window.history.state).toEqual({ __idx: 1, usr: { n: 1 } });
    expect(history.location()).toEqual({ pathname: "/a", search: "?x=1", hash: "#top", state: { n: 1 }, idx: 1 });

    await history.push("b");
    expect(window.location.pathname).toBe("/b");
    expect(history.location().idx).toBe(2);

    await expect(history.replace("/c", "swapped")).resolves.toBe(true);
    expect(window.history.state).toEqual({ __idx: 2, usr: "swapped" });
    expect(updates.map((update) => [update.action, update.location.idx, update.delta])).toEqual([
      ["push", 1, 1],
      ["push", 2, 1],
      ["replace", 2, 0],
    ]);
    expect(updates[2]?.previous.pathname).toBe("/b");
  });

  it("reads __idx back on popstate", async () => {
    await history.push("/a");
    await history.push("/b");

    let popped = nextPop();
    history.go(-2);
    await popped;
    expect(history.location()).toMatchObject({ pathname: "/start", idx: 0, state: { from: "app" } });
    expect(updates.at(-1)).toMatchObject({ action: "pop", delta: -2, previous: { idx: 2 } });

    popped = nextPop();
    window.history.forward();
    await popped;
    expect(history.location()).toMatchObject({ pathname: "/a", idx: 1 });
    expect(updates.at(-1)).toMatchObject({ action: "pop", delta: 1 });
  });

  it("numbers an entry it didn't push, such as a #hash link, as a push", async () => {
    await history.push("/a");
    window.history.pushState(null, "", "#section");
    window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
    expect(history.location()).toMatchObject({ hash: "#section", idx: 2 });
    expect(window.history.state).toEqual({ __idx: 2, usr: null });
  });

  it("refuses another origin", async () => {
    await expect(history.push("https://elsewhere.test/")).rejects.toThrow(/another origin/);
  });

  describe("guardLeave", () => {
    it("blocks a push or replace when a sync guard returns false", async () => {
      const guard = vi.fn<LeaveGuard>(() => false);
      history.guardLeave(guard);
      const length = window.history.length;

      await expect(history.push("/a")).resolves.toBe(false);
      await expect(history.replace("/b")).resolves.toBe(false);
      expect(window.history.length).toBe(length);
      expect(window.location.pathname).toBe("/start");
      expect(window.history.state).toEqual({ __idx: 0, usr: { from: "app" } });
      expect(updates).toEqual([]);
      expect(guard).toHaveBeenCalledWith(
        expect.objectContaining({ action: "push", delta: 1, location: expect.objectContaining({ pathname: "/a", idx: 1 }) }),
      );
    });

    it("waits for an async guard and lets the push through", async () => {
      const answer = deferred<boolean>();
      history.guardLeave(() => answer.promise);
      const pushed = history.push("/a");
      expect(window.location.pathname).toBe("/start");
      answer.resolve(true);
      await expect(pushed).resolves.toBe(true);
      expect(history.location()).toMatchObject({ pathname: "/a", idx: 1 });
    });

    it("blocks on an async false", async () => {
      history.guardLeave(async () => false);
      await expect(history.push("/a")).resolves.toBe(false);
      expect(history.location().pathname).toBe("/start");
    });

    it("drops a push that a newer navigation overtook", async () => {
      const first = deferred<boolean>();
      const remove = history.guardLeave(() => first.promise);
      const slow = history.push("/slow");
      remove();
      await history.push("/fast");
      first.resolve(true);
      await expect(slow).resolves.toBe(false);
      expect(history.location().pathname).toBe("/fast");
    });

    it("stops guarding once removed", async () => {
      const remove = history.guardLeave(() => false);
      remove();
      await expect(history.push("/a")).resolves.toBe(true);
    });

    it("rolls a blocked Back forward by previous - next and skips the rollback's popstate", async () => {
      await history.push("/a");
      await history.push("/b");
      updates = [];
      const guard = vi.fn<LeaveGuard>(() => false);
      const remove = history.guardLeave(guard);
      const go = vi.spyOn(window.history, "go");

      const back = nextPop();
      history.go(-2);
      await back;
      expect(guard).toHaveBeenCalledWith(expect.objectContaining({ action: "pop", delta: -2 }));
      await vi.waitFor(() => expect(go).toHaveBeenLastCalledWith(2));
      await vi.waitFor(() => expect(window.location.pathname).toBe("/b"));
      expect(window.history.state).toMatchObject({ __idx: 2 });
      expect(history.location()).toMatchObject({ pathname: "/b", idx: 2 });
      expect(updates).toEqual([]);

      // The skipped popstate doesn't swallow the next real one.
      remove();
      const again = nextPop();
      window.history.back();
      await again;
      expect(updates).toMatchObject([{ action: "pop", delta: -1 }]);
    });

    it("rolls a blocked Forward back", async () => {
      await history.push("/a");
      const back = nextPop();
      window.history.back();
      await back;
      history.guardLeave(() => false);
      const go = vi.spyOn(window.history, "go");

      const forward = nextPop();
      window.history.forward();
      await forward;
      await vi.waitFor(() => expect(go).toHaveBeenLastCalledWith(-1));
      await vi.waitFor(() => expect(window.location.pathname).toBe("/start"));
      expect(history.location().idx).toBe(0);
    });

    it("commits a pop once an async guard agrees", async () => {
      await history.push("/a");
      const answer = deferred<boolean>();
      history.guardLeave(() => answer.promise);
      updates = [];

      const back = nextPop();
      window.history.back();
      await back;
      expect(history.location().pathname).toBe("/a");
      answer.resolve(true);
      await vi.waitFor(() => expect(history.location()).toMatchObject({ pathname: "/start", idx: 0 }));
      expect(updates).toMatchObject([{ action: "pop", delta: -1 }]);
    });

    it("rolls back after an async guard refuses", async () => {
      await history.push("/a");
      history.guardLeave(async () => false);
      const back = nextPop();
      window.history.back();
      await back;
      await vi.waitFor(() => expect(window.location.pathname).toBe("/a"));
      expect(history.location().idx).toBe(1);
    });
  });

  describe("beforeunload", () => {
    it("is listened for only while a guard is registered", () => {
      const add = vi.spyOn(window, "addEventListener");
      const remove = vi.spyOn(window, "removeEventListener");
      expect(beforeUnloadBlocked()).toBe(false);

      const first = history.guardLeave(() => true);
      const second = history.guardLeave(() => true);
      expect(add.mock.calls.filter(([type]) => type === "beforeunload")).toHaveLength(1);
      expect(beforeUnloadBlocked()).toBe(true);

      first();
      expect(beforeUnloadBlocked()).toBe(true);
      second();
      expect(remove.mock.calls.filter(([type]) => type === "beforeunload")).toHaveLength(1);
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("asks only while a guard's when() returns true", () => {
      let dirty = false;
      history.guardLeave(() => !dirty, { when: () => dirty });
      expect(beforeUnloadBlocked()).toBe(false);
      dirty = true;
      expect(beforeUnloadBlocked()).toBe(true);
      dirty = false;
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("asks while any guard lacks a when", () => {
      history.guardLeave(() => true, { when: () => false });
      const plain = history.guardLeave(() => true);
      expect(beforeUnloadBlocked()).toBe(true);
      plain();
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("still runs a guard whose when() is false on in-app navigation", async () => {
      const guard = vi.fn<LeaveGuard>(() => false);
      history.guardLeave(guard, { when: () => false });
      expect(await history.push("/next")).toBe(false);
      expect(guard).toHaveBeenCalledOnce();
    });

    it("is detached on dispose", () => {
      history.guardLeave(() => true);
      history.dispose();
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("can be turned off", () => {
      history.dispose();
      history = createBrowserHistory({ beforeUnload: false });
      history.guardLeave(() => false);
      expect(beforeUnloadBlocked()).toBe(false);
    });
  });
});

describe("createMemoryHistory", () => {
  it("starts on the last entry", () => {
    const history = createMemoryHistory(["/", "/machines?page=2"]);
    expect(history.location()).toEqual({ pathname: "/machines", search: "?page=2", hash: "", state: undefined, idx: 1 });
    expect(createMemoryHistory().location()).toMatchObject({ pathname: "/", idx: 0 });
    expect(createMemoryHistory([]).location()).toMatchObject({ pathname: "/", idx: 0 });
  });

  it("pushes, replaces and goes", async () => {
    const history = createMemoryHistory(["/"]);
    const updates: HistoryUpdate[] = [];
    history.listen((update) => updates.push(update));

    await history.push("/machines/m1", { from: "list" });
    await history.push("logs#tail");
    expect(history.location()).toEqual({ pathname: "/machines/logs", search: "", hash: "#tail", state: undefined, idx: 2 });
    await history.replace("?tab=events");
    expect(history.location()).toMatchObject({ pathname: "/machines/logs", search: "?tab=events", idx: 2 });

    history.go(-1);
    expect(history.location()).toMatchObject({ pathname: "/machines/m1", state: { from: "list" }, idx: 1 });
    history.go(5);
    history.go(0);
    expect(history.location().idx).toBe(1);

    // A push drops the entries ahead.
    await history.push("/other");
    history.go(1);
    expect(history.location()).toMatchObject({ pathname: "/other", idx: 2 });

    expect(updates.map((update) => [update.action, update.delta])).toEqual([
      ["push", 1],
      ["push", 1],
      ["replace", 0],
      ["pop", -1],
      ["push", 1],
    ]);
  });

  it("guards push, replace and go", async () => {
    const history = createMemoryHistory(["/", "/a"]);
    const guard = vi.fn<LeaveGuard>((update) => update.action === "replace");
    const remove = history.guardLeave(guard);

    await expect(history.push("/b")).resolves.toBe(false);
    await expect(history.replace("/c")).resolves.toBe(true);
    history.go(-1);
    await Promise.resolve();
    expect(history.location()).toMatchObject({ pathname: "/c", idx: 1 });
    expect(guard).toHaveBeenLastCalledWith(expect.objectContaining({ action: "pop", delta: -1 }));

    remove();
    history.go(-1);
    expect(history.location().pathname).toBe("/");
  });

  it("waits for an async guard on go", async () => {
    const history = createMemoryHistory(["/", "/a"]);
    const answer = deferred<boolean>();
    history.guardLeave(() => answer.promise);
    history.go(-1);
    expect(history.location().pathname).toBe("/a");
    answer.resolve(true);
    await vi.waitFor(() => expect(history.location().pathname).toBe("/"));
  });

  it("stops notifying after dispose", async () => {
    const history = createMemoryHistory();
    const listener = vi.fn<(update: HistoryUpdate) => void>();
    history.listen(listener);
    history.guardLeave(() => false);
    history.dispose();
    await expect(history.push("/a")).resolves.toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });
});
