import { Link } from "@lunarhue/gosolid/router";
import type { ErrorProps } from "./$types";

// Catches what any page throws. It renders inside the root layout, so the
// header stays.
export default function ErrorPage(props: ErrorProps) {
  // A failed loader throws an error with the code Go sent, such as not_found.
  const notFound = () => props.error instanceof Error && "code" in props.error && props.error.code === "not_found";
  return (
    <section class="error-view mx-auto max-w-md rounded-xl border border-red-200 bg-red-50 p-8 text-center dark:border-red-900/60 dark:bg-red-950/40">
      <h1 class="text-xl font-semibold text-red-800 dark:text-red-300">{notFound() ? "That project doesn't exist" : "Something went wrong"}</h1>
      <p class="mt-2 text-sm text-red-700/80 dark:text-red-300/70">
        {notFound() ? "No project has that id." : props.error instanceof Error ? props.error.message : String(props.error)}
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
