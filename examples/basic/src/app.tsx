import { RouterView } from "@lunarhue/gosolid/router";

// Rendered inside the router by both generated entries, so the server's tree
// and the client's match. A navigation the middleware turns away with a
// status, such as 403 for a viewer who isn't an admin, shows `status` in
// place of the page until the next navigation.
export default function App() {
  return (
    <RouterView
      fallback={<p>Loading…</p>}
      status={(props) => (
        <p role="alert" class="blocked">
          {props.status === 403 ? "403: you can't open this page." : `The server answered ${props.status}.`}
        </p>
      )}
    />
  );
}
