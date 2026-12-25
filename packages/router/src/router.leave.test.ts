// @vitest-environment jsdom
// useBeforeLeave in a mounted view: blocking, async confirmation and cleanup
// when the page or the whole app goes away.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserHistory,
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  RouterProvider,
  RouterView,
  useBeforeLeave,
  type BeforeLeaveListener,
  type ClientRoute,
  type RouterHistory,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

function deferred<T>() {
  const slot: { resolve?: (value: T) => void } = {};
  const promise = new Promise<T>((resolve) => {
    slot.resolve = resolve;
  });
  return { promise, resolve: (value: T) => slot.resolve?.(value) };
}

/** What the form page's listener does, swapped per test. */
const form = {
  dirty: false,
  listener: vi.fn<BeforeLeaveListener>(() => undefined),
};

function FormPage(): JSX.Element {
  useBeforeLeave((event) => form.listener(event), { when: () => form.dirty });
  return el("p", { class: "form", children: "form" });
}

function PeekGuard(): JSX.Element {
  useBeforeLeave((event) => form.listener(event), { view: "peek" });
  return el("p", { class: "guards-peek", children: "guards peek" });
}

// Solid's strict-read check covers a component made with createComponent, as
// JSX does, but not the page itself, which the view renders with <Dynamic>.
const PeekGuardPage = (): JSX.Element => createComponent(PeekGuard, {});

let thrown: unknown;

function Failed(props: { readonly error: unknown }): JSX.Element {
  thrown = props.error;
  return el("p", { class: "failed" });
}

const routes: readonly ClientRoute[] = [
  { id: "/guards-peek", path: "/guards-peek", page: { default: PeekGuardPage }, errors: [{ default: Failed }] },
  { id: "/form", path: "/form", page: { default: FormPage } },
  { id: "/other", path: "/other", page: { default: () => el("p", { class: "other", children: "other" }) } },
];

function emptyFetch() {
  return vi.fn<(url: string) => Promise<Response>>(() =>
    Promise.resolve(
      new Response(`${JSON.stringify({ type: "match", buildId: "b1", route: "/", params: {} })}\n${JSON.stringify({ type: "done" })}\n`, {
        headers: { "content-type": "application/x-ndjson" },
      }),
    ),
  );
}

function mount(history: RouterHistory, peek?: RouterHistory, peekFirst = false) {
  const peekView = (): JSX.Element => (peek === undefined ? undefined : createComponent(RouterView, { name: "peek", history: peek }));
  const container = document.createElement("div");
  document.body.append(container);
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: createSharedDataCache({ fetch: emptyFetch() }),
        get children() {
          return peekFirst ? [peekView(), createComponent(RouterView, { history })] : [createComponent(RouterView, { history }), peekView()];
        },
      }),
    container,
  );
  return {
    shows: (selector: string): boolean => container.querySelector(selector) !== null,
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

function beforeUnloadBlocked(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeEach(() => {
  form.dirty = false;
  form.listener = vi.fn<BeforeLeaveListener>(() => undefined);
});

describe("useBeforeLeave", () => {
  let view: ReturnType<typeof mount> | undefined;

  afterEach(() => {
    view?.dispose();
    view = undefined;
  });

  it("blocks a navigation while a sync listener calls preventDefault", async () => {
    const history = createMemoryHistory(["/form"]);
    view = mount(history);
    await settle();
    form.listener = vi.fn<BeforeLeaveListener>((event) => event.preventDefault());

    await expect(history.push("/other")).resolves.toBe(false);
    await settle();
    expect(form.listener).toHaveBeenCalledWith(expect.objectContaining({ action: "push", location: expect.objectContaining({ pathname: "/other" }) }));
    expect(view.shows("p.form")).toBe(true);
    expect(history.location().pathname).toBe("/form");
  });

  it("lets a navigation through when the listener doesn't block, and stops once the page unmounts", async () => {
    const history = createMemoryHistory(["/form"]);
    view = mount(history);
    await settle();

    await expect(history.push("/other")).resolves.toBe(true);
    await settle();
    expect(view.shows("p.other")).toBe(true);
    expect(form.listener).toHaveBeenCalledOnce();

    // The form page is gone, so its listener must not run again.
    form.listener.mockImplementation((event) => event.preventDefault());
    await expect(history.push("/form?again")).resolves.toBe(true);
    await expect(history.push("/other")).resolves.toBe(false);
    expect(form.listener).toHaveBeenCalledTimes(2);
  });

  it("waits for an async confirmation and follows its answer", async () => {
    const history = createMemoryHistory(["/form"]);
    view = mount(history);
    await settle();
    let answer = deferred<boolean>();
    form.listener = vi.fn<BeforeLeaveListener>(async (event) => {
      if (!(await answer.promise)) event.preventDefault();
    });

    const cancelled = history.push("/other");
    answer.resolve(false);
    await expect(cancelled).resolves.toBe(false);
    await settle();
    expect(view.shows("p.form")).toBe(true);

    answer = deferred<boolean>();
    const confirmed = history.push("/other");
    await settle();
    expect(view.shows("p.form")).toBe(true);
    answer.resolve(true);
    await expect(confirmed).resolves.toBe(true);
    await settle();
    expect(view.shows("p.other")).toBe(true);
  });

  it("rolls a refused Back back in the browser and leaves nothing armed once the app is disposed", async () => {
    window.history.replaceState(null, "", "/other");
    const history = createBrowserHistory();
    await history.push("/form");
    view = mount(history);
    await settle();
    expect(view.shows("p.form")).toBe(true);

    form.dirty = true;
    expect(beforeUnloadBlocked()).toBe(true);
    form.listener = vi.fn<BeforeLeaveListener>((event) => event.preventDefault());
    window.history.back();
    await vi.waitFor(() => expect(form.listener).toHaveBeenCalledWith(expect.objectContaining({ action: "pop", delta: -1 })));
    await vi.waitFor(() => expect(window.location.pathname).toBe("/form"));
    await settle();
    expect(view.shows("p.form")).toBe(true);

    view.dispose();
    view = undefined;
    expect(beforeUnloadBlocked()).toBe(false);
    await expect(history.push("/other")).resolves.toBe(true);
    expect(form.listener).toHaveBeenCalledOnce();
    history.dispose();
  });

  it("guards a named view that mounts after the component, until it unmounts", async () => {
    const history = createMemoryHistory(["/guards-peek"]);
    const parent = createMemoryHistory(["/?p=/other"]);
    const peek = createQueryViewHistory(parent, "p");
    form.listener.mockImplementation((event) => event.preventDefault());
    view = mount(history, peek);
    await settle();
    expect(view.shows("p.guards-peek")).toBe(true);
    await expect(peek.close()).resolves.toBe(false);
    expect(form.listener).toHaveBeenCalledOnce();

    await history.push("/other");
    await settle();
    await expect(peek.close()).resolves.toBe(true);
    expect(form.listener).toHaveBeenCalledOnce();
  });

  it.each([
    ["a page outside it", "/guards-peek", "/other"],
    ["a page inside it", "/other", "/guards-peek"],
  ])("logs no strict-read warning when %s guards a named view", async (_, path, peeked) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const peek = createQueryViewHistory(createMemoryHistory([`/?p=${peeked}`]), "p");
    form.listener.mockImplementation((event) => event.preventDefault());
    // Mounted first, the peek is there when the page looks it up. Mounted last, it isn't yet.
    for (const peekFirst of [true, false]) {
      form.listener.mockClear();
      view = mount(createMemoryHistory([path]), peek, peekFirst);
      await settle();
      expect(view.shows("p.guards-peek")).toBe(true);
      await expect(peek.close()).resolves.toBe(false);
      expect(form.listener).toHaveBeenCalledOnce();
      view.dispose();
      view = undefined;
    }
    expect(warn.mock.calls).toEqual([]);
    warn.mockRestore();
  });

  it("shows the error view with GS510 when the named view never mounts", async () => {
    const history = createMemoryHistory(["/other"]);
    view = mount(history);
    await settle();
    await history.push("/guards-peek");
    await settle();
    expect(view.shows("p.failed")).toBe(true);
    expect(String(thrown)).toContain("gosolid[GS510]: no <RouterView> named peek");

    // The rest of the app goes on.
    await history.push("/other");
    await settle();
    expect(view.shows("p.other")).toBe(true);
  });
});
