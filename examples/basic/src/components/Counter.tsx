import { createSignal } from "solid-js";
// oxlint-disable-next-line import/no-unassigned-import
import "./Counter.css";

export default function Counter(props: { readonly start: number }) {
  const [count, setCount] = createSignal(props.start);
  return (
    <button type="button" class="counter" onClick={() => setCount((n) => n + 1)}>
      Count {count()}
    </button>
  );
}
