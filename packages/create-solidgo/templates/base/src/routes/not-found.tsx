import { defineRoute } from "@lunarhue/solidgo";

export const route = defineRoute({
  head: { title: "Not found" },
});

// Go answers 404 with this page for any path no route matches, and the
// router shows it for an SPA navigation it can't match.
export default function NotFoundPage() {
  return (
    <section>
      <h1>Not found</h1>
      <p>There is no page here.</p>
    </section>
  );
}
