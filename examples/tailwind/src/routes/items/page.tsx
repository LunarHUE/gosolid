// `search` is this module's schema export below, so the data helper goes by another name.
import { cap, defineData, search as query } from "@lunarhue/solidgo";
import { Link, useNavigate } from "@lunarhue/solidgo/router";
import { For, Show } from "solid-js";
import * as v from "valibot";
import { LocalTime } from "../../components/local-time";
import { StatusBadge } from "../../components/status-badge";
import type { PageProps } from "./$types";

// Go filters: ?q= and ?status= go to item.list as its input, and a change to
// either loads the list again.
export const data = defineData({
  items: cap("item.list", { q: query("q"), status: query("status") }),
});

const statuses = ["all", "active", "paused", "archived"] as const;

export const search = v.object({
  q: v.optional(v.string(), ""),
  status: v.optional(v.picklist(statuses), "all"),
});

export const head = () => ({ title: "Projects" });

export default function ItemsPage(props: PageProps) {
  const navigate = useNavigate();
  const onSubmit = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("q");
    const q = typeof value === "string" ? value.trim() : "";
    void navigate("/items", { search: { status: props.search().status, ...(q === "" ? {} : { q }) } });
  };
  return (
    <section class="space-y-6">
      <div class="flex flex-wrap items-end justify-between gap-4">
        <h1 class="text-3xl font-bold tracking-tight">Projects</h1>
        <form method="get" action="/items" onSubmit={onSubmit} class="flex w-full gap-2 sm:w-auto">
          <input type="hidden" name="status" value={props.search().status} />
          <input
            name="q"
            type="search"
            value={props.search().q}
            placeholder="Search projects"
            class="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm shadow-sm outline-none placeholder:text-zinc-400 focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 sm:w-64 dark:border-zinc-700 dark:bg-zinc-900"
          />
          <button type="submit" class="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-brand-500">
            Search
          </button>
        </form>
      </div>

      <div class="flex gap-2" role="tablist">
        <For each={statuses}>
          {(status) => (
            <Link
              to="/items"
              search={{ status, ...(props.search().q === "" ? {} : { q: props.search().q }) }}
              activeOptions={{ includeSearch: true }}
              class="rounded-full border px-3 py-1 text-sm capitalize"
              activeClass="border-brand-600 bg-brand-600 text-white"
              inactiveClass="border-zinc-300 text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:text-zinc-400"
            >
              {status}
            </Link>
          )}
        </For>
      </div>

      <Show
        when={(props.data.items.data() ?? []).length > 0}
        fallback={<p class="empty rounded-xl border border-dashed border-zinc-300 p-10 text-center text-zinc-500 dark:border-zinc-700">No projects match.</p>}
      >
        <ul class="divide-y divide-zinc-200 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900">
          <For each={props.data.items.data()}>
            {(item) => (
              <li class="item-row">
                <Link
                  to="/items/[id]"
                  params={{ id: item.id }}
                  class="flex items-center gap-4 px-5 py-4 hover:bg-zinc-50 dark:hover:bg-zinc-800/60"
                >
                  <div class="min-w-0 flex-1">
                    <p class="font-medium">{item.name}</p>
                    <p class="truncate text-sm text-zinc-500 dark:text-zinc-400">{item.summary}</p>
                  </div>
                  <StatusBadge status={item.status} />
                  <span class="hidden w-36 text-right text-xs text-zinc-500 sm:block">
                    <LocalTime iso={item.updated} />
                  </span>
                </Link>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <p class="count text-sm text-zinc-500">{props.data.items.data()?.length ?? 0} shown</p>
    </section>
  );
}
