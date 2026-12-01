import type { JSX } from "@solidjs/web";
import { useContext } from "solid-js";
import { PeekIndex, usePeeks } from "./peek.ts";

/**
 * A link that opens `path` as a peek. In the page it opens the first peek;
 * inside a peek it stacks a new one on top. A modified click, or a click
 * with JavaScript off, follows the href like any link.
 */
export function PeekLink(props: { readonly path: string; readonly class?: string; readonly children: JSX.Element }) {
  const peeks = usePeeks();
  const index = useContext(PeekIndex);
  const stack = index === null ? undefined : { from: index };
  return (
    <a
      href={peeks.href(props.path, stack)}
      class={props.class}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        void peeks.open(props.path, stack);
      }}
    >
      {props.children}
    </a>
  );
}
