import { defineRoute } from "@lunarhue/gosolid";
import { useViewStatus } from "@lunarhue/gosolid/router";
import { Show } from "solid-js";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  // Every route in this group needs a session: without one, a cold load gets
  // a 302 and an SPA navigation a redirect frame, both to /login.
  meta: { auth: { session: "required" } },
});

export default function AuthedLayout(props: LayoutProps) {
  // Set when the middleware turns a navigation away, such as 403 for a viewer
  // who isn't an admin. The message takes the page's place until the next
  // navigation.
  const status = useViewStatus();
  // Non-null here: the "required" rule narrows the viewer's type.
  return (
    <div class="authed" data-viewer={props.context.auth.viewer.name}>
      <Show when={status()} fallback={props.children}>
        {(code) => (
          <p role="alert" class="blocked">
            {code() === 403 ? "403: you can't open this page." : `The server answered ${code()}.`}
          </p>
        )}
      </Show>
    </div>
  );
}
