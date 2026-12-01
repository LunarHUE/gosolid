import { clientOnly } from "@lunarhue/solidgo";

const Loaded = clientOnly(() => import("./local-time.client"));

// The server and the hydrating client render the UTC date, so the markup
// matches; the browser then swaps in the local time.
export function LocalTime(props: { iso: string }) {
  return <Loaded iso={props.iso} fallback={<time datetime={props.iso}>{props.iso.slice(0, 10)}</time>} />;
}
