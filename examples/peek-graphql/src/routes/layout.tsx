import { defineRoute } from "@lunarhue/gosolid";
import { Link, RouterView, useRouter, type RouterHistory } from "@lunarhue/gosolid/router";
import { createMemo, createSignal, For, onCleanup } from "solid-js";
import type { PeekMeta } from "../meta.ts";
import { createPeekHistory, PeekContext, PeekIndex, peekPaths, splitPath, usePeeks, withPeeks, type Peeks } from "../peek.ts";
// oxlint-disable-next-line import/no-unassigned-import
import "../styles.css";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  head: { titleTemplate: "%s | peek-graphql" },
});

// The peeks under the one a stacked peek opens from, and that one.
const stacked = (from: number | undefined, list: readonly string[]): readonly string[] => (from === undefined ? [] : list.slice(0, from + 1));

// The root layout, rendered once around the page view: the header and the
// page, then one drawer per ?p= value. It stays mounted while peeks open
// and close, and the page under it keeps its DOM, since the page's data
// doesn't read ?p=. Every view shares the provider's data cache, so a peek
// promoted to the page renders from the data the peek already has.
export default function RootLayout(props: LayoutProps) {
  const router = useRouter();
  const base = router.history;
  if (base === undefined) throw new Error("peek-graphql: the root layout needs the provider's history.");

  const [location, setLocation] = createSignal(base.location(), { ownedWrite: true });
  onCleanup(base.listen((update) => setLocation(update.location)));
  const paths = createMemo(() => peekPaths(location().search));

  // Read the history itself, not the signal, which lags until the next flush.
  const current = (): string[] => peekPaths(base.location().search);
  const peeks: Peeks = {
    paths,
    href: (path, stack) => withPeeks(location(), [...stacked(stack?.from, paths()), path]),
    open: (path, stack) => base.push(withPeeks(base.location(), [...stacked(stack?.from, current()), path])),
    close: (index) => base.push(withPeeks(base.location(), current().slice(0, index))),
    promote(index) {
      const path = current()[index];
      return path === undefined ? Promise.resolve(false) : base.push(path);
    },
  };

  return (
    <PeekContext value={peeks}>
      <header class="top">
        <nav>
          <Link to="/" activeOptions={{ exact: true }}>
            Fleet
          </Link>{" "}
          <Link to="/alerts">Alerts</Link>
        </nav>
      </header>
      <main>{props.children}</main>
      <For each={paths()} keyed={false}>
        {(path, index) => <PeekDrawer index={index} path={path()} history={createPeekHistory(base, index)} />}
      </For>
    </PeekContext>
  );
}

// The module's `route.meta`, which the route table doesn't type.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const metaOf = (module: unknown): PeekMeta | undefined => (module as { readonly route?: { readonly meta?: { readonly peek?: PeekMeta } } }).route?.meta?.peek;

// The peek meta of the route `path` shows. The entries load the modules of
// peeks in the URL up front, so this is in hand while rendering; a peek
// opened later gets it once its module is in.
function usePeekMeta(path: () => string): () => PeekMeta | undefined {
  const router = useRouter();
  const [loaded, setLoaded] = createSignal<ReadonlyMap<string, PeekMeta | undefined>>(new Map(), { ownedWrite: true });
  return createMemo(() => {
    const matched = router.match(splitPath(path()).pathname)?.route;
    if (matched === undefined) return undefined;
    const page = matched.page;
    if (typeof page !== "function") return metaOf(page);
    if (!loaded().has(matched.id)) void page().then((module) => setLoaded((before) => new Map(before).set(matched.id, metaOf(module))));
    return loaded().get(matched.id);
  });
}

function PeekDrawer(props: { readonly index: number; readonly path: string; readonly history: RouterHistory }) {
  const peeks = usePeeks();
  const meta = usePeekMeta(() => props.path);
  return (
    <aside
      class="peek"
      data-peek={props.index}
      data-width={meta()?.width ?? "md"}
      style={{ "--depth": String(props.index) }}
      aria-label={meta()?.title ?? "Peek"}
    >
      <header class="peek-bar">
        <strong>{meta()?.title ?? "Peek"}</strong>
        <span class="peek-actions">
          <button type="button" class="promote" onClick={() => void peeks.promote(props.index)}>
            Open as page
          </button>
          <button type="button" class="close" aria-label="Close peek" onClick={() => void peeks.close(props.index)}>
            ×
          </button>
        </span>
      </header>
      <PeekIndex value={props.index}>
        {/* Each peek is a view of its own, with the drawer instead of the layouts. */}
        <RouterView name={`peek-${props.index}`} history={props.history} skipLayout fallback={<p class="peek-loading">Loading…</p>} />
      </PeekIndex>
    </aside>
  );
}
