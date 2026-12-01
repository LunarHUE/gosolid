import { defineData } from "@lunarhue/solidgo";
import { For, Show } from "solid-js";
import { gql, useQuery } from "../../graphql.ts";
import { PeekLink } from "../../peek-link.tsx";
import { FleetQuery } from "../../queries.ts";
import type { PageProps } from "./$types";

export const data = defineData({
  fleet: gql(FleetQuery),
});

export const head = () => ({ title: "Alerts" });

export default function AlertsPage(props: PageProps) {
  const fleet = useQuery(FleetQuery, props.data.fleet);
  return (
    <section>
      <h1>Alerts</h1>
      <Show when={fleet()} fallback={<p>Loading…</p>}>
        {(result) => (
          <ul class="alerts">
            <For each={result().alerts}>
              {(alert) => (
                <li class={`severity-${alert.severity}`}>
                  <PeekLink path={`/alerts/${alert.id}`}>{alert.message}</PeekLink> on{" "}
                  <PeekLink path={`/machines/${alert.machine.id}`}>{alert.machine.hostname}</PeekLink>
                </li>
              )}
            </For>
          </ul>
        )}
      </Show>
    </section>
  );
}
