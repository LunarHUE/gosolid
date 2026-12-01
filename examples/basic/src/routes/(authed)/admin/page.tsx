import { cap, defineData, defineMeta } from "@lunarhue/solidgo";
import type { PageProps } from "./$types";

// Overrides the group's rule: only admins get past Go's auth middleware.
// Anyone else gets 403.
export const meta = defineMeta({ auth: { session: "admin" } });

export const data = defineData({
  stats: cap("admin.stats", {}),
});

export const head = () => ({ title: "Admin" });

export default function AdminPage(props: PageProps) {
  return (
    <section>
      <h1>Admin</h1>
      <p class="stats">{props.data.stats.data()?.viewers ?? "?"} accounts</p>
    </section>
  );
}
