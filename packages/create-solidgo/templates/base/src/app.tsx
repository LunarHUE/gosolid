import { RouterView } from "@lunarhue/solidgo/router";

// Both generated entries render this inside the router, so the server's tree
// and the browser's match.
export default function App() {
  return <RouterView fallback={<p>Loading…</p>} />;
}
