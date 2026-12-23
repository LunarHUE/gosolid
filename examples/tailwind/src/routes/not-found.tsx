import { defineRoute } from "@lunarhue/gosolid";
import { Link } from "@lunarhue/gosolid/router";

export const route = defineRoute({
  head: { title: "Not found" },
});

// Go answers 404 with this page when no route matches, or a page's loader
// finds nothing, such as a project id that doesn't exist.
export default function NotFoundPage() {
  return (
    <section class="not-found py-24 text-center">
      <p class="text-sm font-semibold text-brand-600">404</p>
      <h1 class="mt-2 text-4xl font-bold tracking-tight">Page not found</h1>
      <p class="mt-4 text-zinc-600 dark:text-zinc-400">There is nothing at this address.</p>
      <Link to="/" class="mt-8 inline-block rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-500">
        Back to the overview
      </Link>
    </section>
  );
}
