import { Link } from "@lunarhue/gosolid/router";
import type { ErrorProps } from "./$types";

// Shown when a loader fails or a page throws. It renders inside the root
// layout, so the header stays. A loader that finds nothing shows
// not-found.tsx instead.
export default function ErrorPage(props: ErrorProps) {
  return (
    <section class="error-view mx-auto max-w-md rounded-xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-900/60 dark:bg-red-950/40">
      <h1 class="text-xl font-semibold text-red-800 dark:text-red-300">Something went wrong</h1>
      <p class="mt-2 text-sm text-red-700/80 dark:text-red-300/70">
        {props.error instanceof Error ? props.error.message : String(props.error)}
      </p>
      <div class="mt-6 flex justify-center gap-3">
        <button
          type="button"
          onClick={() => props.reset()}
          class="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-500"
        >
          Try again
        </button>
        <Link to="/items" activeOptions={{ exact: true }} class="rounded-lg px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-100 dark:text-red-300 dark:hover:bg-red-900/40">
          All projects
        </Link>
      </div>
    </section>
  );
}
