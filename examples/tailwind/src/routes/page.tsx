import { call, defineRoute } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
import { For } from "solid-js";
import type { PageProps } from "./$types";

export const route = defineRoute({
  data: {
    summary: call("item.summary", {}),
  },
  head: { title: "Overview" },
});

export default function HomePage(props: PageProps) {
  const cards = () => {
    const s = props.data.summary.data();
    return [
      { label: "Projects", value: s?.total, status: undefined },
      { label: "Active", value: s?.active, status: "active" as const },
      { label: "Paused", value: s?.paused, status: "paused" as const },
      { label: "Archived", value: s?.archived, status: "archived" as const },
    ];
  };
  return (
    <section class="space-y-8">
      <div>
        <h1 class="text-3xl font-bold tracking-tight">Overview</h1>
        <p class="mt-2 max-w-prose text-zinc-600 dark:text-zinc-400">
          Every page here renders in Go through QuickJS and streams its data. Tailwind's stylesheet ships in the same binary.
        </p>
      </div>
      <dl class="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <For each={cards()}>
          {(card) => (
            <Link
              to="/items"
              search={{ status: card.status ?? "all" }}
              class="stat-card rounded-xl border border-zinc-200 bg-white p-5 shadow-sm transition hover:border-brand-500 hover:shadow-md dark:border-zinc-800 dark:bg-zinc-900"
            >
              <dt class="text-sm text-zinc-500 dark:text-zinc-400">{card.label}</dt>
              <dd class="mt-1 text-3xl font-semibold tabular-nums">{card.value ?? "–"}</dd>
            </Link>
          )}
        </For>
      </dl>
    </section>
  );
}
