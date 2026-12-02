import { defineRoute } from "@lunarhue/gosolid";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  // Every route in this group needs a session: without one, a cold load gets
  // a 302 and an SPA navigation a redirect frame, both to /login.
  meta: { auth: { session: "required" } },
});

export default function AuthedLayout(props: LayoutProps) {
  // Non-null here: the "required" rule narrows the viewer's type.
  return (
    <div class="authed" data-viewer={props.context.auth.viewer.name}>
      {props.children}
    </div>
  );
}
