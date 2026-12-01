import { cap, defineData } from "@lunarhue/solidgo";
import { Link, useSearchParam } from "@lunarhue/solidgo/router";
import { For } from "solid-js";
import * as v from "valibot";
import type { PageProps } from "./$types";

export const data = defineData({
  machines: cap("machine.list", {}),
});

// The route's own query: which machines to list. A bad value reads as "all".
export const search = v.object({
  status: v.optional(v.picklist(["all", "online", "offline"]), "all"),
});

export const head = () => ({ title: "Machines" });

// A filter only this component reads, kept in ?q= without a route export.
function useNameFilter() {
  return useSearchParam("q", v.optional(v.string(), ""));
}

export default function MachinesPage(props: PageProps) {
  const [query, setQuery] = useNameFilter();
  const visible = () =>
    (props.data.machines.data() ?? []).filter((machine) => {
      const status = props.search().status;
      if (status === "online" && !machine.online) return false;
      if (status === "offline" && machine.online) return false;
      return machine.hostname.includes(query());
    });
  return (
    <section>
      <h1>Machines</h1>
      <p class="filters">
        <Link to="/machines" search={{ status: "all" }}>
          All
        </Link>{" "}
        <Link to="/machines" search={{ status: "online" }}>
          Online
        </Link>{" "}
        <Link to="/machines" search={{ status: "offline" }}>
          Offline
        </Link>{" "}
        <label>
          Name <input name="q" value={query()} onInput={(event) => void setQuery(event.currentTarget.value || undefined)} />
        </label>
      </p>
      <p class="count">{visible().length} shown</p>
      <ul class="machines">
        <For each={visible()}>
          {(machine) => (
            <li style={{ height: "48px" }}>
              <Link to="/machines/[id]" params={{ id: machine.id }}>
                {machine.hostname}
              </Link>{" "}
              {machine.online ? "online" : "offline"}
            </li>
          )}
        </For>
      </ul>
    </section>
  );
}
