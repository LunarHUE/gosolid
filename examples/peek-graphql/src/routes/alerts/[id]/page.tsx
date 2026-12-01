import { defineData, defineMeta, param } from "@lunarhue/solidgo";
import { Show } from "solid-js";
import { gql, useQuery } from "../../../graphql.ts";
import { PeekLink } from "../../../peek-link.tsx";
import { AlertQuery } from "../../../queries.ts";
import type { PageProps } from "./$types";

export const meta = defineMeta({ peek: { width: "sm", title: "Alert" } });

export const data = defineData({
  alert: gql(AlertQuery, { id: param("id") }),
});

export const head = (props: PageProps) => ({ title: `Alert ${props.params.id}` });

export default function AlertPage(props: PageProps) {
  const result = useQuery(AlertQuery, props.data.alert);
  return (
    <section class="alert">
      <Show when={result()} fallback={<p>Loading…</p>}>
        {(found) => (
          <Show when={found().alert} fallback={<p class="missing">No alert {props.params.id}.</p>}>
            {(alert) => (
              <>
                <h1 class="message">{alert().message}</h1>
                <p class={`severity-${alert().severity}`}>{alert().severity}</p>
                <p>
                  On <PeekLink path={`/machines/${alert().machine.id}`}>{alert().machine.hostname}</PeekLink>, CPU{" "}
                  <span class="cpu">{alert().machine.cpu}%</span>
                </p>
              </>
            )}
          </Show>
        )}
      </Show>
    </section>
  );
}
