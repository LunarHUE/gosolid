import { defineData, defineMeta, param } from "@lunarhue/solidgo";
import { useLocation, useRouter } from "@lunarhue/solidgo/router";
import { createEffect, createSignal, For, Show, useContext } from "solid-js";
import { gql, useQuery } from "../../../graphql.ts";
import { PeekIndex } from "../../../peek.ts";
import { PeekLink } from "../../../peek-link.tsx";
import { MachineQuery } from "../../../queries.ts";
import type { PageProps } from "./$types";

export const meta = defineMeta({ peek: { width: "md", title: "Machine" } });

export const data = defineData({
  machine: gql(MachineQuery, { id: param("id") }),
});

export const head = (props: PageProps) => ({ title: `Machine ${props.params.id}` });

// Polls the machine while switched on. Each poll is a /_data load of this
// path; the adapter merges what comes back into its cache, so every view
// showing this machine, like the fleet table behind the peek, updates.
function usePolling(every: number) {
  const router = useRouter();
  const location = useLocation();
  const [on, setOn] = createSignal(false);
  createEffect(on, (polling) => {
    if (!polling) return undefined;
    const timer = setInterval(() => void router.revalidate(location().pathname), every);
    return () => clearInterval(timer);
  });
  return [on, setOn] as const;
}

export default function MachinePage(props: PageProps) {
  const result = useQuery(MachineQuery, props.data.machine);
  const [live, setLive] = usePolling(2000);
  // Solid context reaches into a peek like anywhere else.
  const inPeek = useContext(PeekIndex) !== null;
  return (
    <section class="machine" data-in-peek={inPeek ? "true" : "false"}>
      <Show when={result()} fallback={<p>Loading…</p>}>
        {(found) => (
          <Show when={found().machine} fallback={<p class="missing">No machine {props.params.id}.</p>}>
            {(machine) => (
              <>
                <h1 class="hostname">{machine().hostname}</h1>
                <p>
                  {machine().online ? "Online" : "Offline"}, CPU <span class="cpu">{machine().cpu}%</span>{" "}
                  <label>
                    <input type="checkbox" checked={live()} onChange={(event) => setLive(event.currentTarget.checked)} /> Live
                  </label>
                </p>
                <h2>Alerts</h2>
                <ul class="alerts">
                  <For each={machine().alerts} fallback={<li>None.</li>}>
                    {(alert) => (
                      <li class={`severity-${alert.severity}`}>
                        <PeekLink path={`/alerts/${alert.id}`}>{alert.message}</PeekLink>
                      </li>
                    )}
                  </For>
                </ul>
              </>
            )}
          </Show>
        )}
      </Show>
    </section>
  );
}
