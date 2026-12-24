import { defineRoute } from "@lunarhue/gosolid";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  // Runs after the auth middleware of the (authed) layout around it, so it
  // can read the viewer.
  meta: { audit: { area: "admin" } },
});

export default function AdminLayout(props: LayoutProps) {
  return <>{props.children}</>;
}
