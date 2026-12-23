// Formats a timestamp in the viewer's time zone and locale, which only the
// browser knows. It never reaches ssr.js.
export default function LocalTime(props: { iso: string }) {
  const date = () => new Date(props.iso);
  const text = () => date().toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <time datetime={props.iso} class="local-time" title={Intl.DateTimeFormat().resolvedOptions().timeZone}>
      {text()}
    </time>
  );
}
