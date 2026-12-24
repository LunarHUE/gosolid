// One app for the createHydrated() and <ClientOnly> round trip:
// client-only.ssr.test.tsx renders it into hydrated.html, and
// client-only.test.ts hydrates that HTML. Written with createComponent, like
// client-only-app.ts, so both builds of Solid run the same code.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, type Component } from "solid-js";
import { ClientOnly, createHydrated } from "../client-only.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;

const element = (tag: string, className: string, text: string): JSX.Element =>
  createComponent(Tag, { component: tag, class: className, children: text });

export function HydratedApp(props: { readonly onClick: () => void }): JSX.Element {
  const hydrated = createHydrated();
  return createComponent(Tag, {
    component: "main",
    get "data-ready"() {
      return String(hydrated());
    },
    get children() {
      return [
        createComponent(ClientOnly, {
          get fallback() {
            return element("p", "fallback", "loading");
          },
          get children() {
            return element("p", "browser", "browser-only");
          },
        }),
        // After both, so it hydrates only if neither shifted the ids.
        createComponent(Tag, { component: "button", onClick: () => props.onClick(), children: "count" }),
      ];
    },
  });
}
