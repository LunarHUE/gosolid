import { defineRoute } from "@lunarhue/gosolid";
import { lazy, Loading } from "solid-js";

// Its own chunk: a cold load renders it on the server, and a visit through a
// link fetches it then.
const Counter = lazy(() => import("../../../components/Counter.tsx"));

export const route = defineRoute({
  head: { title: "About" },
});

export default function AboutPage() {
  return (
    <section>
      <h1>About</h1>
      <Loading fallback={<p>Loading counter…</p>}>
        <Counter start={3} />
      </Loading>
    </section>
  );
}
