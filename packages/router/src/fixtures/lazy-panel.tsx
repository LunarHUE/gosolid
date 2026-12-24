/** A component the SSR tests load with `lazy()`. */
export default function LazyPanel(props: { readonly name: string }) {
  return <p class="panel">panel {props.name}</p>;
}
