import { defineRoute } from "@lunarhue/gosolid";

export const route = defineRoute({
  head: { title: "Not found" },
});

// Go answers 404 with this page for any path no route matches, and the
// router shows it for one an SPA navigation can't match.
export default function NotFoundPage() {
  return (
    <section>
      <h1>Not found</h1>
      <p class="not-found">There is no page here.</p>
    </section>
  );
}
