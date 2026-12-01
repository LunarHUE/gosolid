import { cap, defineData, param } from "@lunarhue/solidgo";
import { Link } from "@lunarhue/solidgo/router";
import { For, Loading, Show } from "solid-js";
import { LocalTime } from "../../../components/local-time";
import { StatusBadge } from "../../../components/status-badge";
import type { PageProps } from "./$types";

export const data = defineData({
  item: cap("item.get", { id: param("id") }),
  // Most of a second: the shell streams without waiting for it.
  activity: cap("item.activity", { id: param("id") }),
});

export const head = (props: PageProps) => ({ title: props.data.item.data()?.name ?? "Project" });

export default function ItemPage(props: PageProps) {
  // An unknown id fails item.get with not_found. Throwing it hands the page
  // to the nearest error.tsx.
  const item = () => {
    const error = props.data.item.error();
    if (error !== undefined) throw error;
    return props.data.item.data();
  };
  return (
    <article class="space-y-8">
      <Link to="/items" activeOptions={{ exact: true }} class="text-sm text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100">
        ← All projects
      </Link>
      <Show when={item()}>
        {(it) => (
          <header class="space-y-3">
            <div class="flex items-center gap-3">
              <h1 class="item-name text-3xl font-bold tracking-tight">{it().name}</h1>
              <StatusBadge status={it().status} />
            </div>
            <p class="max-w-prose text-zinc-600 dark:text-zinc-400">{it().summary}</p>
            <p class="text-sm text-zinc-500">
              Owned by {it().owner} · updated <LocalTime iso={it().updated} />
            </p>
          </header>
        )}
      </Show>
      <section class="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <h2 class="text-sm font-semibold uppercase tracking-wide text-zinc-500">Activity</h2>
        <Loading fallback={<ActivitySkeleton />}>
          <Show when={props.data.activity.data()} fallback={<ActivitySkeleton />}>
            {(events) => (
              <ol class="activity mt-4 space-y-4 border-l border-zinc-200 pl-5 dark:border-zinc-800">
                <For each={events()}>
                  {(event) => (
                    <li class="relative">
                      <span class="absolute top-1.5 -left-[25px] size-2.5 rounded-full bg-brand-500 ring-4 ring-white dark:ring-zinc-900" />
                      <p class="text-sm">
                        <span class="font-medium">{event.who}</span> {event.what}
                      </p>
                      <p class="text-xs text-zinc-500">
                        <LocalTime iso={event.when} />
                      </p>
                    </li>
                  )}
                </For>
              </ol>
            )}
          </Show>
        </Loading>
      </section>
    </article>
  );
}

function ActivitySkeleton() {
  return (
    <div class="activity-pending mt-4 space-y-3" aria-busy="true">
      <div class="h-4 w-3/4 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
      <div class="h-4 w-1/2 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
      <div class="h-4 w-2/3 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
    </div>
  );
}
