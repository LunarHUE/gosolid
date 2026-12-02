import { defineRoute } from "@lunarhue/solidgo";
import * as v from "valibot";
import type { PageProps } from "./$types";

export const route = defineRoute({
  search: v.object({
    next: v.optional(v.string(), "/machines"),
  }),
  head: { title: "Sign in" },
});

// A plain form post: Go's /auth/login sets the session cookie and redirects
// to next with a full page load.
export default function LoginPage(props: PageProps) {
  return (
    <section>
      <h1>Sign in</h1>
      <form method="post" action="/auth/login">
        <input type="hidden" name="next" value={props.search().next} />
        <button type="submit" name="viewer" value="ada">
          Sign in as ada (admin)
        </button>{" "}
        <button type="submit" name="viewer" value="bob">
          Sign in as bob
        </button>
      </form>
    </section>
  );
}
