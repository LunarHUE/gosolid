import { call, defineRoute, param } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
import { Loading, Show } from "solid-js";
import type { PageProps } from "./$types";

export const route = defineRoute({
  data: {
    machine: call("machine.get", { id: param("id") }),
    // Takes most of a second, so the page streams without waiting for it.
    metrics: call("machine.metrics", { id: param("id") }),
  },
  head: ({ data }) => ({
    title: data.machine.data()?.hostname ?? "Machine",
  }),
});

export default function MachinePage(props: PageProps) {
  return (
    <section>
      <h1 class="hostname">{props.data.machine.data()?.hostname ?? "Loading…"}</h1>
      <p class="viewer">Viewed by {props.context.auth.viewer.name}</p>
      <p>
        <Link to="." hash="metrics">
          Link to metrics
        </Link>
      </p>
      <Loading fallback={<p class="metrics-pending">Loading metrics…</p>}>
        <Show when={props.data.metrics.data()} fallback={<p class="metrics-pending">Loading metrics…</p>}>
          {(m) => (
            <p id="metrics" class="metrics">
              CPU {m().cpu}%, memory {m().memory}%
            </p>
          )}
        </Show>
      </Loading>
    </section>
  );
}
