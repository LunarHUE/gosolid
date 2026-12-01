import type { RouterHistory } from "@lunarhue/solidgo";
import { RouterProvider, RouterView, type ClientRoute, type SharedDataCache } from "@lunarhue/solidgo/router";
import { createSignal, onCleanup, Show, untrack } from "solid-js";

export interface AppProps {
  readonly routes: readonly ClientRoute[];
  readonly cache: SharedDataCache;
  readonly history: RouterHistory;
  /** The middleware context the server rendered with. The client leaves it out and adopts the server's. */
  readonly context?: { readonly [name: string]: unknown } | undefined;
}

/** The router and its one view. Both entries render it, so the server's tree and the client's match. */
export function App(props: AppProps) {
  // A /_data load that middleware stopped with a status, such as 403 for a
  // viewer who isn't an admin. The next navigation clears it.
  const [blocked, setBlocked] = createSignal<number | undefined>(undefined);
  const history = untrack(() => props.history);
  onCleanup(history.listen(() => setBlocked(undefined)));
  return (
    <RouterProvider routes={props.routes} cache={props.cache} context={props.context} onStatus={(status) => setBlocked(status)}>
      <Show when={blocked()}>
        {(status) => (
          <p role="alert" class="blocked">
            {status() === 403 ? "403: you can't open this page." : `The server answered ${status()}.`}
          </p>
        )}
      </Show>
      <RouterView history={history} fallback={<p>Loading…</p>} notFound={(p) => <p>No page at {p.pathname}.</p>} />
    </RouterProvider>
  );
}
