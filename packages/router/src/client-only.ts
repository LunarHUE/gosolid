// `clientOnly()`: a component that only ever renders in the browser.
//
// Written with createMemo instead of JSX, like router.ts. The server renders
// the fallback inside a memo, and so does the client while it hydrates, so
// both build the fallback under the same owners and claim the same nodes.
import { isServer, type JSX } from "@solidjs/web";
import { createComponent, createMemo, createSignal, isHydrating, omit, onSettled, untrack, type Component, type ComponentProps } from "solid-js";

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
 * In the server bundle the SolidGo Vite plugin removes `loader`, so the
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
  const ClientOnly = (props: ClientOnlyProps<T>): JSX.Element => {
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
  return Object.assign(ClientOnly, {
    preload: async (): Promise<void> => {
      // oxlint-disable-next-line typescript/no-unnecessary-condition
      if (isServer || loader === undefined) return;
      await load();
    },
  });
}
