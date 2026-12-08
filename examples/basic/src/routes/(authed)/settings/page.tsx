import { defineRoute } from "@lunarhue/gosolid";
import { useBeforeLeave } from "@lunarhue/gosolid/router";
import { createSignal } from "solid-js";

export const route = defineRoute({
  head: { title: "Settings" },
});

export default function SettingsPage() {
  const [saved, setSaved] = createSignal("ada@example.com");
  const [draft, setDraft] = createSignal("ada@example.com");
  const dirty = () => draft() !== saved();

  // Leaving with unsaved changes asks first. A refused Back is undone.
  // `when` keeps the browser from asking on tab close while nothing changed.
  useBeforeLeave(
    (event) => {
      if (dirty() && !confirm("Discard your unsaved changes?")) event.preventDefault();
    },
    { when: dirty },
  );

  return (
    <section>
      <h1>Settings</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(draft());
        }}
      >
        <label>
          Email <input name="email" value={draft()} onInput={(event) => setDraft(event.currentTarget.value)} />
        </label>{" "}
        <button type="submit">Save</button>
      </form>
      <p class="state">{dirty() ? "Unsaved changes" : "Saved"}</p>
    </section>
  );
}
