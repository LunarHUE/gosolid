// `clientOnly()`: a component that only ever renders in the browser.
//
// Written with createMemo instead of JSX, like router.ts. The server renders
// the fallback inside a memo, and so does the client while it hydrates, so
// both build the fallback under the same owners and claim the same nodes.
import { isServer, type JSX } from "@solidjs/web";
import { $PROXY, createComponent, createMemo, createSignal, isHydrating, omit, onSettled, untrack, type Component, type ComponentProps } from "solid-js";

/** Props of a `clientOnly()` component: the loaded component's own, plus what renders until it loads. */
export type ClientOnlyProps<T extends Component<any>> = ComponentProps<T> & {
  /** Renders on the server, while the client hydrates, and until the module loads. */
  readonly fallback?: JSX.Element;
};

/** A component made by `clientOnly()`. */
export interface ClientOnlyComponent<T extends Component<any>> {
  (props: ClientOnlyProps<T>): JSX.Element;
  /** Starts loading the module, say on hover, so the component shows at once when it mounts. Does nothing on the server. */
  readonly preload: () => Promise<void>;
}

// A memo renders as its current value; Solid's JSX type leaves accessors out.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const view = (memo: () => unknown): JSX.Element => memo as unknown as JSX.Element;

type Loaded<T> = { readonly component: T } | { readonly error: unknown };

/**
 * Returns an accessor that is `false` on the server and while the client
 * hydrates, then flips to `true` once hydration settles. Outside hydration
 * (such as client-side SPA navigations) it starts `true` immediately so there
 * is no fallback flash.
 */
export function createHydrated(): () => boolean {
  const browser = !isServer;
  const hydrating = isHydrating();
  const [hydrated, setHydrated] = createSignal(browser && !hydrating);
  // onSettled takes a hydration id, so the server has to call it too, though it
  // never runs the callback. Without that, every id after this one is off by one
  // and the client can't claim the server's nodes.
  if (isServer || hydrating) {
    onSettled(() => {
      setHydrated(true);
    });
  }
  return hydrated;
}

/** Props for `<ClientOnly>`. */
export interface ClientOnlyBoundaryProps {
  /** Renders on the server and while the client hydrates. */
  readonly fallback?: JSX.Element;
  /** Evaluated and rendered only in the browser, after hydration. */
  readonly children: JSX.Element;
}

/**
 * Renders `children` only in the browser after hydration, showing `fallback`
 * during SSR and hydration so markup matches. Solid passes `children` as a
 * getter, so browser reads inside `children` never run on the server.
 *
 * `<ClientOnly>` protects render-time code only; it does not remove static
 * imports from `ssr.js`. For modules that read browser globals at import time,
 * use `clientOnly(() => import("./x.client"))` instead.
 */
export function ClientOnly(props: ClientOnlyBoundaryProps): JSX.Element {
  const hydrated = createHydrated();
  return view(createMemo(() => (hydrated() ? props.children : props.fallback)));
}

/**
 * Wraps a component that needs the browser, such as an editor or a map, so
 * it never runs in QuickJS:
 *
 * ```tsx
 * const Terminal = clientOnly(() => import("./Terminal"));
 * <Terminal session={id} fallback={<pre>Connecting…</pre>} />
 * ```
 *
 * The server renders `fallback`. The client renders it too while it
 * hydrates, so the markup matches, then loads the module and swaps the
 * component in. After hydration, as on an SPA navigation, the module starts
 * loading as soon as the component is created. A failed import throws to the
 * nearest error boundary.
 *
 * In the server bundle the GoSolid Vite plugin removes `loader`, so the
 * module and everything it imports stay out of `ssr.js`.
 */
export function clientOnly<T extends Component<any>>(loader: () => Promise<{ readonly default: T }>): ClientOnlyComponent<T> {
  let loaded: Loaded<T> | undefined;
  let pending: Promise<Loaded<T>> | undefined;
  const load = (): Promise<Loaded<T>> =>
    (pending ??= loader().then(
      (module): Loaded<T> => (loaded = { component: module.default }),
      (error: unknown): Loaded<T> => {
        // The next component created tries again.
        pending = undefined;
        return { error };
      },
    ));

  // The server and the client run the same primitives in the same order, so
  // both hand out the same hydration ids to the fallback and what follows it.
  const LazyClientOnly = (props: ClientOnlyProps<T>): JSX.Element => {
    // The Vite plugin strips the loader from the server bundle.
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    const browser = !isServer && loader !== undefined;
    const hydrating = isHydrating();
    const [state, setState] = createSignal<Loaded<T> | undefined>(browser && !hydrating ? loaded : undefined);
    const start = (): void => {
      if (browser && untrack(state) === undefined) void load().then(setState);
    };
    onSettled(start);
    if (!hydrating) start();
    const rest = omit(props, "fallback");
    return view(
      createMemo(() => {
        const current = state();
        if (current === undefined) return props.fallback;
        if ("error" in current) throw current.error;
        // ComponentProps<T> is what T takes.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return createComponent(current.component, rest as ComponentProps<T>);
      }),
    );
  };
  return Object.assign(LazyClientOnly, {
    preload: async (): Promise<void> => {
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (isServer || loader === undefined) return;
      await load();
    },
  });
}

// Solid's own props: a spread's proxy may gain a fallback later, so it always counts.
const mayHaveFallback = (props: unknown): props is object =>
  typeof props === "object" && props !== null && untrack(() => $PROXY in props || "fallback" in props);

const alreadyLoaded = (): Promise<void> => Promise.resolve();

/**
 * The component a `*.client.tsx` module default-exports, for a module that
 * only runs in the browser and imports it statically. The GoSolid Vite plugin
 * writes this call for such an import. TypeScript gives the import the same
 * type as a `clientOnly()` component, so this makes the rest of that type
 * true: `preload()` resolves at once, and `fallback` never reaches the
 * component, which renders right away.
 *
 * `get` reads the import, which an import cycle may not have filled in yet.
 * A default export that isn't a function, or that has a `preload` of its own,
 * such as a `clientOnly()` component, comes back as it is.
 *
 * @internal
 */
export function eagerClientComponent<T>(get: () => T): T {
  let value: T | undefined;
  try {
    value = get();
  } catch {
    // Not initialized yet, so the component is read when it renders.
  }
  if (value !== undefined && (typeof value !== "function" || "preload" in value)) return value;
  const call = (...args: readonly unknown[]): unknown => {
    const component = get();
    return typeof component === "function" ? Reflect.apply(component, undefined, args) : undefined;
  };
  // A proxy, so whatever else the export has, such as a static or a constructor, still works.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return new Proxy(typeof value === "function" ? value : call, {
    apply(target, self, args: unknown[]): unknown {
      const [props, ...rest] = args;
      return Reflect.apply(target, self, mayHaveFallback(props) ? [omit(props as { fallback?: unknown }, "fallback"), ...rest] : args);
    },
    get: (target, key, receiver): unknown => (key === "preload" ? alreadyLoaded : Reflect.get(target, key, receiver)),
    has: (target, key) => key === "preload" || Reflect.has(target, key),
  }) as T;
}
