import { defineMeta } from "@lunarhue/solidgo";
import type { LayoutProps } from "./$types";

// Every route in this group needs a session: without one, a cold load gets
// a 302 and an SPA navigation a redirect frame, both to /login.
export const meta = defineMeta({ auth: { session: "required" } });

export default function AuthedLayout(props: LayoutProps) {
  // Non-null here: the "required" rule narrows the viewer's type.
  return (
    <div class="authed" data-viewer={props.context.auth.viewer.name}>
      {props.children}
    </div>
  );
}
