// An app behind `gosolid.WithRewrite("/items/old", "/items/new?ref=promo")`:
// rewrite.ssr.test.tsx renders the target into rewrite.html, and
// client.rewrite.test.ts hydrates that page at /items/old. Written with
// createComponent, not JSX, so both builds of Solid run the same code and
// allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, createSignal, merge, type Component } from "solid-js";
import { Link, type ClientRoute } from "../router.js";

// Links to this app's routes, which the package's own types don't know, and
// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const AnyLink = Link as unknown as Component<Record<string, unknown>>;
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;

const link = (id: string, props: Record<string, unknown>): JSX.Element => createComponent(AnyLink, merge({ id, children: id }, props));
const item = (id: string): Record<string, unknown> => ({ to: "/items/[id]", params: { id }, activeClass: "on now", inactiveClass: "off" });

const both = { activeClass: "on now", inactiveClass: "off" };
/** Links whose own `class` shares names with `activeClass` or `inactiveClass`. */
export const classCases: Readonly<Record<string, Record<string, unknown>>> = {
  array: { ...both, class: ["tab", "on"] },
  "array-off": { ...both, class: ["tab", "off"] },
  object: { ...both, class: { tab: true, on: true } },
  "object-off": { ...both, class: { tab: true, off: true } },
  "joined-key": { ...both, class: { "tab on": true } },
  "joined-key-off": { ...both, class: { "tab off": true } },
  nested: { ...both, class: ["tab", [["on"], { off: true }]] },
  "later-key": { ...both, class: [{ on: true, off: true }, { on: false }, { off: false }] },
  "later-joined-key": { ...both, class: { "tab on": true, on: false, off: false } },
  whitespace: { activeClass: "  on\n now ", inactiveClass: "\toff ", class: ["  tab \n on ", { " off  x ": true }] },
  string: { ...both, class: "tab on off" },
  "active-only": { activeClass: "on now", class: ["tab", "on"] },
  "active-only-bare": { activeClass: "on now" },
  "inactive-only": { inactiveClass: "off", class: { tab: true, off: true } },
  "inactive-only-bare": { inactiveClass: "off" },
};
const caseLinks = (prefix: string): JSX.Element =>
  Object.entries(classCases).flatMap(([name, props]) => ["old", "new"].map((id) => link(`${prefix}-${name}-${id}`, { ...item(id), activeClass: undefined, inactiveClass: undefined, ...props })));

const [fresh, setFresh] = createSignal(false);
/** Renders the same links again in the browser, after hydration. */
export const showFresh = setFresh;
const FreshLinks = (): JSX.Element =>
  createComponent(Tag, {
    component: "div",
    get children() {
      return fresh() ? caseLinks("fresh") : undefined;
    },
  });

function ItemPage(): JSX.Element {
  return createComponent(Tag, {
    component: "nav",
    get children() {
      return [
        link("floor", { to: ".", search: (prev: object) => ({ ...prev, floor: "2" }) }),
        link("hash", { to: ".", hash: "top" }),
        // The browser shows one of these two, and the server rendered the other.
        link("old", item("old")),
        link("new", item("new")),
        link("old-string", { ...item("old"), class: "tab" }),
        link("new-object", { ...item("new"), class: { tab: true, off: false } }),
        link("own-current", { ...item("old"), "aria-current": "step" }),
        caseLinks("case"),
        createComponent(FreshLinks, {}),
      ];
    },
  });
}

export const routes: readonly ClientRoute[] = [{ id: "/items/[id]", path: "/items/{id}", page: { default: ItemPage } }];
