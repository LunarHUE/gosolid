import { defineData } from "@lunarhue/solidgo";
import { For, Show } from "solid-js";
import { gql, useQuery } from "../graphql.ts";
import { PeekLink } from "../peek-link.tsx";
import { FleetQuery } from "../queries.ts";
import type { PageProps } from "./$types";

export const data = defineData({
  fleet: gql(FleetQuery),
});

export const head = () => ({ title: "Fleet" });

export default function FleetPage(props: PageProps) {
  const fleet = useQuery(FleetQuery, props.data.fleet);
  return (
    <section class="fleet">
      <h1>Fleet</h1>
      <Show when={fleet()} fallback={<p>Loading…</p>}>
        {(result) => (
          <table class="machines">
            <thead>
              <tr>
                <th>Host</th>
                <th>Status</th>
                <th>CPU</th>
              </tr>
            </thead>
            <tbody>
              <For each={result().machines}>
                {(machine) => (
                  <tr data-machine={machine.id}>
                    <td>
                      <PeekLink path={`/machines/${machine.id}`}>{machine.hostname}</PeekLink>
                    </td>
                    <td>{machine.online ? "online" : "offline"}</td>
                    <td class="cpu">{machine.cpu}%</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        )}
      </Show>
    </section>
  );
}
