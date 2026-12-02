import { defineRoute } from "@lunarhue/solidgo";
import { Link } from "@lunarhue/solidgo/router";
import { Show } from "solid-js";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  // Every page runs Go's auth middleware. Here it only looks the viewer up;
  // the (authed) group asks for more.
  meta: { auth: { session: "optional" } },
});

export default function RootLayout(props: LayoutProps) {
  return (
    <>
      <header>
        <nav>
          <Link to="/">Home</Link> <Link to="/machines">Machines</Link> <Link to="/settings">Settings</Link>{" "}
          <Link to="/admin">Admin</Link>{" "}
          <Show when={props.context.auth.viewer} fallback={<Link to="/login">Sign in</Link>}>
            {(viewer) => (
              <form method="post" action="/auth/logout" class="viewer">
                Signed in as <strong>{viewer().name}</strong> <button type="submit">Sign out</button>
              </form>
            )}
          </Show>
        </nav>
      </header>
      <main>{props.children}</main>
    </>
  );
}
