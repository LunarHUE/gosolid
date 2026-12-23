// GoSolid's Vite plugin makes this a clientOnly() component, since the file
// is .client.tsx: ssr.js never has it, and it takes a fallback.
import BrowserTime from "./local-time.client";

// The server and the hydrating client render the UTC date, so the markup
// matches; the browser then swaps in the local time.
export function LocalTime(props: { iso: string }) {
  return <BrowserTime iso={props.iso} fallback={<time datetime={props.iso}>{props.iso.slice(0, 10)}</time>} />;
}
