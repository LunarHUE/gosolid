import { call, defineRoute } from "@lunarhue/gosolid";
import { Card } from "@gosolid-app/ui";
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
      <Card title="Hello from packages/ui">
        <p>Rendered by Go {props.data.site.data()?.goVersion}.</p>
        <p>
          Edit <code>apps/web/src/routes/page.tsx</code>, <code>apps/web/app.go</code> or{" "}
          <code>packages/ui/src/card.tsx</code> and save.
        </p>
      </Card>
    </section>
  );
}
