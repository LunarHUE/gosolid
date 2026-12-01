import { RouterView } from "@lunarhue/solidgo/router";
import "./app.css";

// Rendered inside the router on the server and in the browser. Importing
// app.css here puts Tailwind on every page: the production build links the
// hashed stylesheet, and the dev server links /src/app.css?direct.
export default function App() {
  return <RouterView fallback={<p class="p-8 text-sm text-zinc-500">Loading…</p>} />;
}
