// `<head>` tags from a route's `head` export. On the server the router hands
// them to Solid's useHead, which writes them into the document's `<head>`. On
// the client it patches `document.title` and the `<meta>` tags it owns, which
// carry MANAGED_ATTR, so meta tags the app wrote itself are never touched.
//
// No Solid here: router.ts does the wiring.

/** One `<meta>` tag, as its attributes: `{ name: "description", content: "..." }`. */
export type HeadMeta = { readonly [attribute: string]: string };

/** What a route's `head` export returns. */
export interface HeadDescriptor {
  readonly title?: string;
  readonly meta?: readonly HeadMeta[];
}

/** Marks the `<meta>` tags the router wrote. */
export const MANAGED_ATTR = "data-solidgo-head";

/** The tags useHead renders on the server for `head`. */
export function headTags(head: HeadDescriptor | undefined): { tag: "title" | "meta"; props: Record<string, string> }[] {
  if (head === undefined) return [];
  const tags: { tag: "title" | "meta"; props: Record<string, string> }[] = [];
  if (head.title !== undefined) tags.push({ tag: "title", props: { children: head.title } });
  for (const meta of head.meta ?? []) tags.push({ tag: "meta", props: { ...meta, [MANAGED_ATTR]: "" } });
  return tags;
}

/**
 * Sets the title, when `head` has one, and swaps the managed `<meta>` tags for
 * those in `head`. A route without `head` leaves the title as it is and drops
 * the managed tags of the route before it.
 */
export function applyHead(doc: Document, head: HeadDescriptor | undefined): void {
  if (head?.title !== undefined && doc.title !== head.title) doc.title = head.title;
  for (const node of Array.from(doc.head.querySelectorAll(`meta[${MANAGED_ATTR}]`))) node.remove();
  for (const meta of head?.meta ?? []) {
    const node = doc.createElement("meta");
    for (const [name, value] of Object.entries(meta)) node.setAttribute(name, value);
    node.setAttribute(MANAGED_ATTR, "");
    doc.head.append(node);
  }
}
