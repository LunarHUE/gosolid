// One app for the clientOnly() round trip: client-only.ssr.test.tsx renders
// it on the server into client-only.html, and client-only.test.ts hydrates
// that HTML. Written with createComponent, like hydration-app.ts, so both
// builds of Solid run the same code.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, type Component } from "solid-js";
import type { ClientOnlyComponent } from "../client-only.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;

const element = (tag: string, className: string, text: string): JSX.Element =>
  createComponent(Tag, { component: tag, class: className, children: text });

/** Stands in for a component that needs the browser. */
export function Widget(props: { readonly label: string }): JSX.Element {
  return createComponent(Tag, {
    component: "p",
    class: "widget",
    get children() {
      return `widget:${props.label}`;
    },
  });
}

export function ClientOnlyApp(props: { readonly widget: ClientOnlyComponent<typeof Widget> }): JSX.Element {
  return createComponent(Tag, {
    component: "main",
    get children() {
      return [
        element("h1", "title", "page"),
        createComponent(props.widget, {
          label: "w1",
          get fallback() {
            return element("p", "fallback", "loading");
          },
        }),
        element("footer", "footer", "end"),
      ];
    },
  });
}
