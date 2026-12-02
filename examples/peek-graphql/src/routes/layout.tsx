import { defineRoute } from "@lunarhue/solidgo";
import { Link } from "@lunarhue/solidgo/router";
import type { LayoutProps } from "./$types";

export const route = defineRoute({
  head: { titleTemplate: "%s | peek-graphql" },
});

// Wraps the page view only: peeks render with skipLayout, inside their drawer.
export default function RootLayout(props: LayoutProps) {
  return (
    <>
      <header class="top">
        <nav>
          <Link to="/" activeOptions={{ exact: true }}>
            Fleet
          </Link>{" "}
          <Link to="/alerts">Alerts</Link>
        </nav>
      </header>
      <main>{props.children}</main>
    </>
  );
}
