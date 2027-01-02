import { call, defineRoute } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";

export const route = defineRoute({
  // Go runs the site.info loader from app.go before the page renders, on the
  // server for the first load and through /_data after that.
  data: {
    site: call("site.info", {}),
  },
  head: ({ data }) => ({
    title: data.site.data()?.name ?? "gosolid-app",
  }),
});

export default function HomePage(props: PageProps) {
  return (
    <section>
      <h1>{props.data.site.data()?.name ?? "Loading…"}</h1>
      <p>Rendered by Go {props.data.site.data()?.goVersion}.</p>
      <p>
        Edit <code>src/routes/page.tsx</code> or <code>app.go</code> and save.
      </p>
    </section>
  );
}
