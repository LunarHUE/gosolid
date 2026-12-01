import { Link } from "@lunarhue/solidgo/router";
import type { LayoutProps } from "./$types";

// Wraps every page. Add Go middleware with defineMeta to run it on each one.
export default function RootLayout(props: LayoutProps) {
  return (
    <div>
      <header>
        <nav>
          <Link to="/">Home</Link>
        </nav>
      </header>
      <main>{props.children}</main>
    </div>
  );
}
