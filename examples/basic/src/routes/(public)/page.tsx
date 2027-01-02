import { call, defineRoute } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";
import type { PageProps } from "./$types";

export const route = defineRoute({
  data: {
    site: call("site.info", {}),
  },
  head: ({ data }) => ({
    title: data.site.data()?.name ?? "GoSolid basic",
    meta: [{ name: "description", content: "The smallest GoSolid app." }],
  }),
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
