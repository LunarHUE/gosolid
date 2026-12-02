import { RouterView } from "@lunarhue/gosolid/router";
// The stylesheet is imported for its side effect.
// oxlint-disable-next-line import/no-unassigned-import
import "./app.css";

// Rendered inside the router on the server and in the browser. Importing
// app.css here puts Tailwind on every page: the production build links the
// hashed stylesheet, and the dev server links /src/app.css?direct.
export default function App() {
  return <RouterView fallback={<p class="p-8 text-sm text-zinc-500">Loading…</p>} />;
}
