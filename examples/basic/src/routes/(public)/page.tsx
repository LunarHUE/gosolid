import { cap, defineData } from "@lunarhue/solidgo";
import { Link } from "@lunarhue/solidgo/router";
import type { PageProps } from "./$types";

export const data = defineData({
  site: cap("site.info", {}),
});

export const head = (props: PageProps) => ({
  title: props.data.site.data()?.name ?? "SolidGo basic",
  meta: [{ name: "description", content: "The smallest SolidGo app." }],
});

export default function HomePage(props: PageProps) {
  return (
    <section>
      <h1>{props.data.site.data()?.name ?? "Loading…"}</h1>
      <p class="fleet-size">{props.data.site.data()?.machines ?? "?"} machines in the fleet.</p>
      <p>
        <Link to="/machines/[id]" params={{ id: "m1" }} class="to-m1">
          Open m1
        </Link>
      </p>
    </section>
  );
}
