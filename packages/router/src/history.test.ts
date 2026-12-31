// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserHistory,
  createMemoryHistory,
  updateHistory,
  type BeforeLeaveEvent,
  type BeforeLeaveListener,
  type HistoryUpdate,
  type HistoryWindow,
  type LeaveGuard,
  type RouterHistory,
} from "./history.js";
import { browserHistories } from "./internal.js";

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

const allow: BeforeLeaveListener = () => undefined;
const block: BeforeLeaveListener = (event) => event.preventDefault();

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

  it("can go back only to entries it has seen since the page loaded", async () => {
    expect(history.canGoBack?.()).toBe(false);
    await history.push("/a");
    expect(history.canGoBack?.()).toBe(true);
    await history.replace("/b");
    expect(history.canGoBack?.()).toBe(true);

    // A reload keeps the browser's entries, but nothing says what they are.
    history.dispose();
    history = createBrowserHistory();
    expect(history.location()).toMatchObject({ pathname: "/b", idx: 1 });
    expect(history.canGoBack?.()).toBe(false);
    await history.push("/c");
    expect(history.canGoBack?.()).toBe(true);

    let popped = nextPop();
    history.go(-2);
    await popped;
    expect(history.location().idx).toBe(0);
    expect(history.canGoBack?.()).toBe(false);
    popped = nextPop();
    history.go(1);
    await popped;
    expect(history.canGoBack?.()).toBe(true);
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

  /** Pushes /a and /form, goes Back and leaves its prompt open. `answers` settles each prompt in turn. */
  async function promptForBack() {
    await history.push("/a");
    await history.push("/form");
    const answers: ((leave: boolean) => void)[] = [];
    const stop = history.beforeLeave(async (event) => {
      const answer = deferred<boolean>();
      answers.push(answer.resolve);
      if (!(await answer.promise)) event.preventDefault();
    });
    const back = nextPop();
    window.history.back();
    await back;
    expect(window.location.pathname).toBe("/a");
    expect(answers).toHaveLength(1);
    updates = [];
    return { answers, stop };
  }

  /** What a page load for another build waits for first. */
  const rejoin = (): Promise<void> | undefined => browserHistories.get(history)?.();

  /** The page the browser and the history each say they are on. */
  const where = () => {
    const { pathname, idx } = history.location();
    expect(window.history.state).toMatchObject({ __idx: idx });
    return [window.location.pathname, pathname, idx];
  };

  describe("beforeLeave", () => {
    it("blocks a push or replace when a sync listener calls preventDefault", async () => {
      const listener = vi.fn<BeforeLeaveListener>(block);
      history.beforeLeave(listener);
      const length = window.history.length;

      await expect(history.push("/a")).resolves.toBe(false);
      await expect(history.replace("/b")).resolves.toBe(false);
      expect(window.history.length).toBe(length);
      expect(window.location.pathname).toBe("/start");
      expect(window.history.state).toEqual({ __idx: 0, usr: { from: "app" } });
      expect(updates).toEqual([]);
      expect(listener).toHaveBeenCalledWith(
        expect.objectContaining({ action: "push", delta: 1, location: expect.objectContaining({ pathname: "/a", idx: 1 }) }),
      );
    });

    it("lets a push through when a sync listener doesn't call preventDefault", async () => {
      const listener = vi.fn<BeforeLeaveListener>(() => undefined);
      history.beforeLeave(listener);
      await expect(history.push("/a")).resolves.toBe(true);
      expect(history.location()).toMatchObject({ pathname: "/a", idx: 1 });
      expect(listener).toHaveBeenCalledOnce();
    });

    it("waits for an async listener that confirms", async () => {
      const answer = deferred<boolean>();
      history.beforeLeave(async (event) => {
        if (!(await answer.promise)) event.preventDefault();
      });
      const pushed = history.push("/a");
      expect(window.location.pathname).toBe("/start");
      answer.resolve(true);
      await expect(pushed).resolves.toBe(true);
      expect(history.location()).toMatchObject({ pathname: "/a", idx: 1 });
    });

    it("blocks when an async listener cancels", async () => {
      const answer = deferred<boolean>();
      history.beforeLeave(async (event) => {
        if (!(await answer.promise)) event.preventDefault();
      });
      const pushed = history.push("/a");
      answer.resolve(false);
      await expect(pushed).resolves.toBe(false);
      expect(history.location().pathname).toBe("/start");
    });

    it("ignores preventDefault once the listener has settled", async () => {
      let late: BeforeLeaveEvent | undefined;
      history.beforeLeave((event) => {
        late = event;
        return undefined;
      });
      await expect(history.push("/a")).resolves.toBe(true);
      late?.preventDefault();
      await expect(history.push("/b")).resolves.toBe(true);
      expect(history.location().pathname).toBe("/b");
    });

    it("runs listeners in order and stops at the first that blocks", async () => {
      const calls: string[] = [];
      history.beforeLeave(() => void calls.push("first"));
      const second = history.beforeLeave((event) => {
        calls.push("second");
        event.preventDefault();
      });
      history.beforeLeave(() => void calls.push("third"));

      await expect(history.push("/a")).resolves.toBe(false);
      expect(calls).toEqual(["first", "second"]);

      second();
      calls.length = 0;
      await expect(history.push("/a")).resolves.toBe(true);
      expect(calls).toEqual(["first", "third"]);
    });

    it("skips a listener removed while an earlier one waits", async () => {
      const answer = deferred<boolean>();
      history.beforeLeave(async () => {
        await answer.promise;
        return undefined;
      });
      const stale = vi.fn<BeforeLeaveListener>(block);
      const remove = history.beforeLeave(stale);

      const pushed = history.push("/a");
      remove();
      answer.resolve(true);
      await expect(pushed).resolves.toBe(true);
      expect(stale).not.toHaveBeenCalled();
    });

    it("blocks and rejects the push when a listener throws or rejects, then recovers", async () => {
      const remove = history.beforeLeave(() => {
        throw new Error("sync boom");
      });
      await expect(history.push("/a")).rejects.toThrow("sync boom");
      remove();

      const removeAsync = history.beforeLeave(() => Promise.reject(new Error("async boom")));
      await expect(history.replace("/b")).rejects.toThrow("async boom");
      expect(history.location()).toMatchObject({ pathname: "/start", idx: 0 });
      expect(updates).toEqual([]);
      removeAsync();

      await expect(history.push("/c")).resolves.toBe(true);
      expect(history.location()).toMatchObject({ pathname: "/c", idx: 1 });
    });

    it("drops a push that a newer navigation overtook", async () => {
      const first = deferred<boolean>();
      const remove = history.beforeLeave(async () => {
        await first.promise;
        return undefined;
      });
      const slow = history.push("/slow");
      remove();
      await history.push("/fast");
      first.resolve(true);
      await expect(slow).resolves.toBe(false);
      expect(history.location().pathname).toBe("/fast");
    });

    it("stops guarding once removed", async () => {
      const remove = history.beforeLeave(block);
      remove();
      await expect(history.push("/a")).resolves.toBe(true);
    });

    it("rolls a blocked Back forward by previous - next and skips the rollback's popstate", async () => {
      await history.push("/a");
      await history.push("/b");
      updates = [];
      const listener = vi.fn<BeforeLeaveListener>(block);
      const remove = history.beforeLeave(listener);
      const go = vi.spyOn(window.history, "go");

      const back = nextPop();
      history.go(-2);
      await back;
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ action: "pop", delta: -2 }));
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
      history.beforeLeave(block);
      const go = vi.spyOn(window.history, "go");

      const forward = nextPop();
      window.history.forward();
      await forward;
      await vi.waitFor(() => expect(go).toHaveBeenLastCalledWith(-1));
      await vi.waitFor(() => expect(window.location.pathname).toBe("/start"));
      expect(history.location().idx).toBe(0);
    });

    it("commits a pop once an async listener confirms", async () => {
      await history.push("/a");
      const answer = deferred<boolean>();
      history.beforeLeave(async (event) => {
        if (!(await answer.promise)) event.preventDefault();
      });
      updates = [];

      const back = nextPop();
      window.history.back();
      await back;
      expect(history.location().pathname).toBe("/a");
      answer.resolve(true);
      await vi.waitFor(() => expect(history.location()).toMatchObject({ pathname: "/start", idx: 0 }));
      expect(updates).toMatchObject([{ action: "pop", delta: -1 }]);
    });

    it.each([
      ["Back", [0, 1]],
      ["link", [1, 0]],
    ])("stays put when a push overtakes a Back prompt and both are refused, the %s one first", async (_name, order) => {
      const { answers } = await promptForBack();
      const pushed = history.push("/b");
      expect(answers).toHaveLength(2);
      for (const i of order) {
        answers[i]?.(false);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      await expect(pushed).resolves.toBe(false);
      expect(where()).toEqual(["/form", "/form", 2]);
      expect(updates).toEqual([]);
    });

    it("ignores the answer to a Back prompt that a refused push overtook", async () => {
      const { answers } = await promptForBack();
      const pushed = history.push("/b");
      answers[1]?.(false);
      await expect(pushed).resolves.toBe(false);
      answers[0]?.(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(where()).toEqual(["/form", "/form", 2]);
    });

    it("adds an allowed push after the entry it left, not after the one Back had reached", async () => {
      const { answers, stop } = await promptForBack();
      const pushed = history.push("/b");
      answers[1]?.(true);
      await expect(pushed).resolves.toBe(true);
      expect(where()).toEqual(["/b", "/b", 3]);
      stop();

      // A refused Back from /b is undone, and the next one asks again.
      const ask = vi.fn<BeforeLeaveListener>(block);
      const remove = history.beforeLeave(ask);
      for (const times of [1, 2]) {
        window.history.back();
        await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(times));
        await vi.waitFor(() => expect(where()).toEqual(["/b", "/b", 3]));
      }
      remove();
      const back = nextPop();
      window.history.back();
      await back;
      expect(where()).toEqual(["/form", "/form", 2]);
    });

    it("waits for the browser to be back even when no guard is left, and resolves against the page", async () => {
      const { stop } = await promptForBack();
      stop();
      await expect(history.replace("?x=1")).resolves.toBe(true);
      expect(where()).toEqual(["/form", "/form", 2]);
      expect(window.location.search).toBe("?x=1");
    });

    it("lets a listener refuse Back and go elsewhere", async () => {
      await history.push("/a");
      await history.push("/form");
      const stop = history.beforeLeave((event) => {
        event.preventDefault();
        stop();
        void history.push("/login");
      });
      window.history.back();
      await vi.waitFor(() => expect(where()).toEqual(["/login", "/login", 3]));
    });

    it("undoes Back when a push to another origin overtakes its prompt", async () => {
      await promptForBack();
      await expect(history.push("https://elsewhere.test/")).rejects.toThrow(/another origin/);
      await vi.waitFor(() => expect(where()).toEqual(["/form", "/form", 2]));
    });

    it("undoes both Backs when the second one is refused", async () => {
      const { answers } = await promptForBack();
      const back = nextPop();
      window.history.back();
      await back;
      answers[1]?.(false);
      await vi.waitFor(() => expect(where()).toEqual(["/form", "/form", 2]));
      answers[0]?.(true);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(where()).toEqual(["/form", "/form", 2]);
    });

    it("puts back the entry a #hash link replaced during a Back prompt", async () => {
      const { answers } = await promptForBack();
      window.history.pushState(null, "", "#section");
      window.dispatchEvent(new PopStateEvent("popstate", { state: null }));
      expect(answers).toHaveLength(2);
      answers[1]?.(false);
      await vi.waitFor(() => expect(where()).toEqual(["/form", "/form", 2]));
      expect(window.location.hash).toBe("");
    });

    describe("taking the browser back to the page before a page load", () => {
      it("has nothing to do while the browser is on the page", async () => {
        await history.push("/a");
        expect(rejoin()).toBeUndefined();
      });

      it("drops the prompt for Back, whatever its answer", async () => {
        const { answers } = await promptForBack();
        const back = rejoin();
        answers[0]?.(true);
        await back;
        expect(where()).toEqual(["/form", "/form", 2]);
        expect(updates).toEqual([]);
        expect(rejoin()).toBeUndefined();
      });

      it("waits for a refused Back that is still being undone", async () => {
        const { answers } = await promptForBack();
        answers[0]?.(false);
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        expect(window.location.pathname).toBe("/a");
        await rejoin();
        expect(where()).toEqual(["/form", "/form", 2]);
      });

      it("ends on the page of a push made meanwhile", async () => {
        const { stop } = await promptForBack();
        stop();
        const back = rejoin();
        const pushed = history.push("/newer");
        await back;
        expect(where()).toEqual(["/newer", "/newer", 3]);
        await expect(pushed).resolves.toBe(true);
      });

      it("ends on the entry of a Back made meanwhile", async () => {
        const { stop } = await promptForBack();
        stop();
        const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
        const back = rejoin();
        go.mockRestore();
        // Instead of the return, the browser goes further back.
        window.history.go(-1);
        await back;
        expect(where()).toEqual(["/start", "/start", 0]);
      });

      it("undoes a second Back that asks again", async () => {
        const { answers } = await promptForBack();
        const go = vi.spyOn(window.history, "go").mockImplementation(() => {});
        const back = rejoin();
        go.mockRestore();
        window.history.go(-1);
        await back;
        expect(answers).toHaveLength(2);
        expect(where()).toEqual(["/form", "/form", 2]);
        expect(updates).toEqual([]);
      });

      it("puts the page's URL and state in the entry the browser is on when it can't go back", async () => {
        await promptForBack();
        vi.spyOn(window.history, "go").mockImplementation(() => {});
        await rejoin();
        expect(where()).toEqual(["/form", "/form", 1]);
        expect(rejoin()).toBeUndefined();
      });
    });

    it("rolls back after an async listener cancels", async () => {
      await history.push("/a");
      history.beforeLeave(async (event) => {
        await Promise.resolve();
        event.preventDefault();
      });
      const back = nextPop();
      window.history.back();
      await back;
      await vi.waitFor(() => expect(window.location.pathname).toBe("/a"));
      expect(history.location().idx).toBe(1);
    });
  });

  describe("guardLeave (deprecated)", () => {
    it("blocks on false, sync or async", async () => {
      const guard = vi.fn<LeaveGuard>(() => false);
      const remove = history.guardLeave(guard);
      await expect(history.push("/a")).resolves.toBe(false);
      expect(guard).toHaveBeenCalledWith(expect.objectContaining({ action: "push", delta: 1 }));
      remove();

      history.guardLeave(async () => false);
      await expect(history.replace("/b")).resolves.toBe(false);
      expect(history.location().pathname).toBe("/start");
    });

    it("allows on true, sync or async", async () => {
      history.guardLeave(() => true);
      const answer = deferred<boolean>();
      history.guardLeave(() => answer.promise);
      const pushed = history.push("/a");
      answer.resolve(true);
      await expect(pushed).resolves.toBe(true);
      expect(history.location().pathname).toBe("/a");
    });

    it("rolls back a Back it refuses", async () => {
      await history.push("/a");
      history.guardLeave(() => false);
      const back = nextPop();
      window.history.back();
      await back;
      await vi.waitFor(() => expect(window.location.pathname).toBe("/a"));
      expect(history.location().idx).toBe(1);
    });

    it("runs alongside beforeLeave listeners, in the order they were added", async () => {
      const calls: string[] = [];
      history.beforeLeave(() => void calls.push("listener"));
      const remove = history.guardLeave(() => {
        calls.push("guard");
        return false;
      });
      await expect(history.push("/a")).resolves.toBe(false);
      expect(calls).toEqual(["listener", "guard"]);
      remove();
      expect(beforeUnloadBlocked()).toBe(true);
    });
  });

  describe("beforeunload", () => {
    it("is listened for only while a guard is registered", () => {
      const add = vi.spyOn(window, "addEventListener");
      const remove = vi.spyOn(window, "removeEventListener");
      expect(beforeUnloadBlocked()).toBe(false);

      const first = history.beforeLeave(allow);
      const second = history.beforeLeave(allow);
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
      history.beforeLeave(allow, { when: () => dirty });
      expect(beforeUnloadBlocked()).toBe(false);
      dirty = true;
      expect(beforeUnloadBlocked()).toBe(true);
      dirty = false;
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("asks while any guard lacks a when", () => {
      history.beforeLeave(allow, { when: () => false });
      const plain = history.beforeLeave(allow);
      expect(beforeUnloadBlocked()).toBe(true);
      plain();
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("still runs a guard whose when() is false on in-app navigation", async () => {
      const listener = vi.fn<BeforeLeaveListener>((event) => event.preventDefault());
      history.beforeLeave(listener, { when: () => false });
      expect(await history.push("/next")).toBe(false);
      expect(listener).toHaveBeenCalledOnce();
    });

    it("is detached on dispose", () => {
      history.beforeLeave(allow);
      history.dispose();
      expect(beforeUnloadBlocked()).toBe(false);
    });

    it("can be turned off", () => {
      history.dispose();
      history = createBrowserHistory({ beforeUnload: false });
      history.beforeLeave((event) => event.preventDefault());
      expect(beforeUnloadBlocked()).toBe(false);
    });
  });
});

/**
 * A tab with no entry before the app, whose `go()` runs on `step()`. As in a
 * browser, a `go()` past either end does nothing.
 */
function fakeWindow(withNavigation: boolean) {
  const listeners = new Set<(event: { preventDefault(): void }) => void>();
  let entries = [{ state: null as unknown, url: new URL("https://app.test/a"), key: "0" }];
  let index = 0;
  let keys = 0;
  const moves: number[] = [];
  // As in a browser, an entry's index is live, and -1 once it is replaced or dropped.
  const listed = () =>
    entries.map((entry) => ({
      get index() {
        return entries.indexOf(entry);
      },
      key: entry.key,
      sameDocument: true,
    }));
  const at = () => {
    const entry = entries[index];
    if (entry === undefined) throw new Error(`no entry ${index}`);
    return entry;
  };
  const pop = () => {
    for (const listener of listeners) listener({ preventDefault: () => {} });
  };
  const put = (state: unknown, url: string | null | undefined, key: string) => {
    entries[index] = { state, url: new URL(url ?? at().url.href, at().url), key };
  };
  const push = (state: unknown, url?: string | null) => {
    const next = { state, url: new URL(url ?? at().url.href, at().url), key: String((keys += 1)) };
    entries = [...entries.slice(0, index + 1), next];
    index += 1;
  };
  const win: HistoryWindow = {
    get location() {
      return at().url;
    },
    history: {
      get state() {
        return at().state;
      },
      pushState: (state, _unused, url) => push(state, url),
      replaceState: (state, _unused, url) => put(state, url, at().key),
      go: (delta = 0) => void moves.push(delta),
    },
    ...(withNavigation
      ? {
          navigation: {
            get currentEntry() {
              return listed()[index] ?? null;
            },
            entries: listed,
          },
        }
      : {}),
    addEventListener: (type, listener) => void (type === "popstate" && listeners.add(listener)),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return {
    win,
    moves,
    /** Runs the oldest waiting `go()`. */
    step: () => {
      const to = index + (moves.shift() ?? 0);
      if (to === index || entries[to] === undefined) return;
      index = to;
      pop();
    },
    /** Drops the router's state, as a scroll spy does. */
    spy: (hash: string) => put(null, hash, at().key),
    clickHash: (hash: string) => {
      push(null, hash);
      pop();
    },
    where: () => [at().url.pathname + at().url.search + at().url.hash, index],
  };
}

const flushPromises = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe.each([
  ["with the Navigation API", true],
  ["without the Navigation API", false],
])("entries whose state other code dropped, %s", (_name, withNavigation) => {
  const start = () => {
    const tab = fakeWindow(withNavigation);
    const history = createBrowserHistory({ window: tab.win });
    const answers: ((leave: boolean) => void)[] = [];
    const guard = () =>
      history.beforeLeave(async (event) => {
        const answer = deferred<boolean>();
        answers.push(answer.resolve);
        if (!(await answer.promise)) event.preventDefault();
      });
    const back = () => {
      tab.win.history.go(-1);
      tab.step();
    };
    const expectAt = (url: string, idx: number) => {
      expect(tab.where()).toEqual([url, idx]);
      const { pathname, search, hash, idx: own } = history.location();
      expect([pathname + search + hash, own]).toEqual([url, idx]);
      expect(tab.win.history.state).toMatchObject({ __idx: idx });
    };
    return { tab, history, answers, guard, back, expectAt };
  };

  afterEach(() => vi.useRealTimers());

  it("undoes a refused Back to one, and goes on from there", async () => {
    const { tab, history, answers, guard, back, expectAt } = start();
    tab.spy("#spy");
    await history.push("/form");
    guard();
    back();
    expect(answers).toHaveLength(1);
    answers[0]?.(false);
    await flushPromises();
    tab.step();
    expectAt("/form", 1);

    const pushed = history.push("/b");
    answers[1]?.(true);
    await expect(pushed).resolves.toBe(true);
    expectAt("/b", 2);
    back();
    answers[2]?.(true);
    await flushPromises();
    expectAt("/form", 1);
  });

  it("undoes a refused Back when both entries lost it", async () => {
    const { tab, history, answers, guard, back, expectAt } = start();
    tab.spy("#one");
    await history.push("/form");
    tab.spy("#two");
    guard();
    back();
    answers[0]?.(false);
    await flushPromises();
    tab.step();
    await flushPromises();
    expect(answers).toHaveLength(1);
    expectAt("/form#two", 1);
    const pushed = history.push("/b");
    answers[1]?.(true);
    await expect(pushed).resolves.toBe(true);
    expectAt("/b", 2);
  });

  it("adds an allowed push after the page when it overtakes a Back to one, and drops the old answer", async () => {
    const { tab, history, answers, guard, back, expectAt } = start();
    tab.spy("#spy");
    await history.push("/form");
    guard();
    back();
    const pushed = history.push("/b");
    answers[1]?.(true);
    await flushPromises();
    tab.step();
    await expect(pushed).resolves.toBe(true);
    answers[0]?.(true);
    await flushPromises();
    expectAt("/b", 2);
  });

  it("doesn't ask again when the page's own entry is the one that lost it", async () => {
    const { tab, history, answers, guard, back, expectAt } = start();
    await history.push("/form");
    tab.spy("#spy");
    guard();
    back();
    answers[0]?.(false);
    await flushPromises();
    tab.step();
    await flushPromises();
    expect(answers).toHaveLength(1);
    expectAt("/form#spy", 1);
  });

  it("keeps a redirect from a Back listener when the current entry lost its state", async () => {
    const { tab, history, back, expectAt } = start();
    await history.push("/form");
    tab.spy("#spy");
    let redirect: Promise<boolean> | undefined;
    const stop = history.beforeLeave((event) => {
      if (event.action !== "pop") return;
      event.preventDefault();
      stop();
      redirect = history.push("/b");
    });
    back();
    tab.step();
    await expect(redirect).resolves.toBe(true);
    expectAt("/b", 2);
  });

  it.each(["push", "update"])("keeps an allowed %s during Back when the current entry lost its state", async (action) => {
    const { tab, history, answers, guard, back, expectAt } = start();
    await history.push("/form");
    tab.spy("#spy");
    guard();
    back();
    const moved = action === "push" ? history.push("/b") : updateHistory(history, "replace", () => ({ to: "?q=new" }));
    answers[1]?.(true);
    await flushPromises();
    tab.step();
    await expect(moved).resolves.toBe(true);
    answers[0]?.(true);
    await flushPromises();
    expect(answers).toHaveLength(2);
    if (action === "push") expectAt("/b", 2);
    else expectAt("/form?q=new", 1);
  });

  it("waits for a slow browser before an allowed push", async () => {
    vi.useFakeTimers();
    const { tab, history, answers, guard, back, expectAt } = start();
    await history.push("/form");
    guard();
    back();
    const pushed = history.push("/b");
    answers[1]?.(true);
    await vi.advanceTimersByTimeAsync(900);
    expect(tab.where()).toEqual(["/a", 0]);
    tab.step();
    await expect(pushed).resolves.toBe(true);
    expectAt("/b", 2);
    await vi.advanceTimersByTimeAsync(5000);
    expectAt("/b", 2);
  });

  it("gives up on a go() that never lands, and a late popstate asks nothing", async () => {
    vi.useFakeTimers();
    const { tab, history, answers, guard, back, expectAt } = start();
    await history.push("/form");
    guard();
    back();
    answers[0]?.(false);
    await vi.advanceTimersByTimeAsync(5000);
    tab.step();
    await flushPromises();
    expect(answers).toHaveLength(1);
    expectAt("/form", 1);

    back();
    answers[1]?.(false);
    await flushPromises();
    tab.moves.length = 0;
    const pushed = history.push("/b");
    answers[2]?.(true);
    await vi.advanceTimersByTimeAsync(1100);
    await expect(pushed).resolves.toBe(true);
    // Added after the entry the browser is on, and numbered from it.
    expectAt("/b", 1);
  });

  it("puts the page's entry back when two #hash links during a Back prompt replaced it", async () => {
    const { tab, history, answers, guard, back, expectAt } = start();
    await history.push("/form");
    guard();
    back();
    tab.clickHash("#x");
    tab.clickHash("#y");
    expect(answers).toHaveLength(3);
    answers[2]?.(false);
    await flushPromises();
    tab.step();
    expectAt("/form", 1);
    expect(answers).toHaveLength(3);
  });

  it("recovers when a #hash link dropped the page's entry during a Back prompt", async () => {
    vi.useFakeTimers();
    const { tab, history, answers, guard, expectAt } = start();
    for (const to of ["/b", "/c", "/form"]) await history.push(to);
    const stop = guard();
    tab.win.history.go(-2);
    tab.step();
    tab.clickHash("#x");
    expect(answers).toHaveLength(2);
    answers[1]?.(false);
    await flushPromises();
    if (withNavigation) expectAt("/form", 2);
    stop();
    const pushed = history.push("/d");
    await vi.advanceTimersByTimeAsync(1100);
    await expect(pushed).resolves.toBe(true);
    expectAt("/d", 3);
  });
});

describe.each([
  ["createBrowserHistory", () => createBrowserHistory()],
  ["createMemoryHistory", () => createMemoryHistory(["/list?keep=1"])],
])("writes in a row on %s", (_name, create) => {
  let history: RouterHistory;
  beforeEach(() => {
    window.history.replaceState(null, "", "/list?keep=1");
    history = create();
  });
  afterEach(() => history.dispose());

  const add = (pair: string, action: "push" | "replace" = "replace"): Promise<boolean> =>
    updateHistory(history, action, () => ({ to: `${history.location().search}&${pair}` }));

  it("commits at once when every listener answers at once", async () => {
    history.beforeLeave(allow);
    history.guardLeave(() => true);
    const first = history.push("/a");
    expect(history.location().pathname).toBe("/a");
    const second = history.push("/b");
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(history.location()).toMatchObject({ pathname: "/b", idx: 2 });
  });

  it("builds each update from the one before, though a listener is async", async () => {
    history.beforeLeave(async () => undefined);
    await expect(Promise.all([add("a=1"), add("b=2", "push"), add("c=3")])).resolves.toEqual([true, true, true]);
    expect(history.location()).toMatchObject({ search: "?keep=1&a=1&b=2&c=3", idx: 1 });
  });

  it("asks about one update at a time and leaves out a refused or failed one", async () => {
    const asked: string[] = [];
    history.beforeLeave(async (event) => {
      asked.push(event.location.search);
      await Promise.resolve();
      if (event.location.search.includes("a=1")) event.preventDefault();
      if (event.location.search.includes("b=2")) throw new Error("boom");
    });
    const results = await Promise.allSettled([add("a=1"), add("b=2"), add("c=3")]);
    expect(results.map((result) => (result.status === "fulfilled" ? result.value : "rejected"))).toEqual([false, "rejected", true]);
    expect(asked).toEqual(["?keep=1&a=1", "?keep=1&b=2", "?keep=1&c=3"]);
    expect(history.location().search).toBe("?keep=1&c=3");
  });

  it("drops the waiting updates when a push overtakes them", async () => {
    const answer = deferred<boolean>();
    const stop = history.beforeLeave(async () => {
      await answer.promise;
      return undefined;
    });
    const waiting = [add("a=1"), add("b=2")];
    stop();
    await history.push("/other");
    answer.resolve(true);
    await expect(Promise.all(waiting)).resolves.toEqual([false, false]);
    expect(history.location()).toMatchObject({ pathname: "/other", search: "" });
  });
});

describe("createMemoryHistory", () => {
  it("can go back while an entry comes before", async () => {
    const memory = createMemoryHistory(["/a"]);
    expect(memory.canGoBack?.()).toBe(false);
    await memory.push("/b");
    expect(memory.canGoBack?.()).toBe(true);
    memory.go(-1);
    expect(memory.canGoBack?.()).toBe(false);
    expect(createMemoryHistory(["/a", "/b"]).canGoBack?.()).toBe(true);
  });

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
    const guard = vi.fn<BeforeLeaveListener>((event) => (event.action === "replace" ? undefined : event.preventDefault()));
    const remove = history.beforeLeave(guard);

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
    history.beforeLeave(async (event) => {
      if (!(await answer.promise)) event.preventDefault();
    });
    history.go(-1);
    expect(history.location().pathname).toBe("/a");
    answer.resolve(true);
    await vi.waitFor(() => expect(history.location().pathname).toBe("/"));
  });

  it("keeps the entry when an async listener cancels go", async () => {
    const history = createMemoryHistory(["/", "/a"]);
    const answer = deferred<boolean>();
    const settled = deferred<undefined>();
    history.beforeLeave(async (event) => {
      if (!(await answer.promise)) event.preventDefault();
      settled.resolve(undefined);
      return undefined;
    });
    history.go(-1);
    answer.resolve(false);
    await settled.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(history.location().pathname).toBe("/a");
  });

  it("still runs a deprecated guardLeave guard", async () => {
    const history = createMemoryHistory(["/"]);
    history.guardLeave(() => false);
    await expect(history.push("/a")).resolves.toBe(false);
  });

  it("stops notifying after dispose", async () => {
    const history = createMemoryHistory();
    const listener = vi.fn<(update: HistoryUpdate) => void>();
    history.listen(listener);
    history.beforeLeave((event) => event.preventDefault());
    history.dispose();
    await expect(history.push("/a")).resolves.toBe(true);
    expect(listener).not.toHaveBeenCalled();
  });
});
