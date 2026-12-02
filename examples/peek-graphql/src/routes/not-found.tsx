import { defineRoute } from "@lunarhue/gosolid";

export const route = defineRoute({
  head: { title: "Not found" },
});

export default function NotFoundPage() {
  return (
    <section>
      <h1>Not found</h1>
      <p class="not-found">There is no page here.</p>
    </section>
  );
}
