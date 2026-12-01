import { cap, defineData } from "@lunarhue/solidgo";
import { Card } from "@solidgo-app/ui";
import type { PageProps } from "./$types";

// Go runs the site.info loader from app.go before the page renders, on the
// server for the first load and through /_data after that.
export const data = defineData({
  site: cap("site.info", {}),
});

export const head = (props: PageProps) => ({
  title: props.data.site.data()?.name ?? "solidgo-app",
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
