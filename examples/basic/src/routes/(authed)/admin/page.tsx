import { call, defineRoute } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";

export const route = defineRoute({
  // Overrides the group's rule: only admins get past Go's auth middleware.
  // Anyone else gets 403.
  meta: { auth: { session: "admin" } },
  data: {
    stats: call("admin.stats", {}),
  },
  head: { title: "Admin" },
});

export default function AdminPage(props: PageProps) {
  return (
    <section>
      <h1>Admin</h1>
      <p class="stats">{props.data.stats.data()?.viewers ?? "?"} accounts</p>
    </section>
  );
}
