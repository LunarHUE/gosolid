// `<head>` tags from the `head` of a route's layouts and page. On the
// server the router hands them to Solid's useHead, which writes them into the
// document's `<head>`. On the client it patches `document.title` and the
// `<meta>` and `<link>` tags it owns, which carry MANAGED_ATTR, so tags the app
// wrote itself are never touched.
//
// No Solid here: router.ts does the wiring.
import type { HeadDescriptor, HeadLink, HeadMeta } from "./index.js";

/** Marks the `<meta>` and `<link>` tags the router wrote. */
export const MANAGED_ATTR = "data-gosolid-head";

type Tag = { tag: "title" | "meta" | "link"; props: Attributes };

/** A tag's attributes, as name to value. An undefined one is left out, as on the server. */
type Attributes = { readonly [name: string]: string | undefined };

type TitleTemplate = NonNullable<HeadDescriptor["titleTemplate"]>;

function applyTemplate(template: TitleTemplate | undefined, title: string): string {
  if (template === undefined) return title;
  return typeof template === "function" ? template(title) : template.split("%s").join(title);
}

// A tag nested deeper replaces one with the same key.
function metaKey(meta: Attributes): string | undefined {
  const name = meta["name"] ?? meta["property"] ?? meta["http-equiv"];
  if (name !== undefined) return `n:${name}`;
  return meta["charset"] === undefined ? undefined : "charset";
}

function linkKey(link: HeadLink): string {
  return link.rel === "canonical" ? "canonical" : `${link.rel} ${link.href}`;
}

// Later items replace earlier ones with the same key, at the later position.
function byKey<T>(items: readonly T[], key: (item: T) => string | undefined): T[] {
  const out = new Map<unknown, T>();
  for (const item of items) {
    const k = key(item) ?? {};
    out.delete(k);
    out.set(k, item);
  }
  return [...out.values()];
}

/**
 * Folds the heads of a route's layouts and page, outermost first, into one.
 * The innermost title wins, wrapped by the nearest `titleTemplate` above it.
 * A template wraps the titles nested below its level, not its own level's
 * title. A level with `titleTemplate: null` opts itself and the levels below
 * it out of the templates above. When no level at or below a function
 * template sets a title, the title is what the template returns for
 * `undefined`. Meta and links add up; a deeper tag replaces one with the same
 * `name`, `property` or `http-equiv`, and a deeper canonical link replaces
 * the outer. Undefined when no level has a head.
 */
export function mergeHeads(heads: readonly (HeadDescriptor | undefined)[]): HeadDescriptor | undefined {
  let title: string | undefined;
  let template: TitleTemplate | undefined;
  // Whether a title at or below the level of `template` has been seen.
  let titled = true;
  const meta: HeadMeta[] = [];
  const links: HeadLink[] = [];
  let any = false;
  for (const head of heads) {
    if (head === undefined) continue;
    any = true;
    if (head.titleTemplate === null) template = undefined;
    if (head.title !== undefined) {
      title = applyTemplate(template, head.title);
      titled = true;
    }
    if (head.titleTemplate !== undefined && head.titleTemplate !== null) {
      template = head.titleTemplate;
      titled = head.title !== undefined;
    }
    meta.push(...(head.meta ?? []));
    links.push(...(head.links ?? []));
  }
  if (!any) return undefined;
  if (!titled && typeof template === "function") title = template(undefined);
  return { ...(title === undefined ? {} : { title }), meta: byKey(meta, metaKey), links: byKey(links, linkKey) };
}

const has = (tag: Attributes, name: string): boolean => tag[name] !== undefined;

/**
 * `head` without the tags that are nothing until their data lands: a `<meta>`
 * with no `content` and a `<link>` with no `href`. Dropped before the merge, so
 * an outer tag they would replace stays.
 */
export function draftOf(head: HeadDescriptor | undefined): HeadDescriptor | undefined {
  if (head === undefined) return undefined;
  return {
    ...head,
    meta: (head.meta ?? []).filter((meta) => has(meta, "charset") || has(meta, "content")),
    links: (head.links ?? []).filter((link) => has(link, "href")),
  };
}

/** The tags useHead renders on the server for `head`. */
export function headTags(head: HeadDescriptor | undefined): Tag[] {
  if (head === undefined) return [];
  const tags: Tag[] = [];
  if (head.title !== undefined) tags.push({ tag: "title", props: { children: head.title } });
  for (const meta of head.meta ?? []) tags.push({ tag: "meta", props: { ...meta, [MANAGED_ATTR]: "" } });
  for (const link of head.links ?? []) tags.push({ tag: "link", props: { ...link, [MANAGED_ATTR]: "" } });
  return tags;
}

function signature(attributes: Attributes): string {
  return JSON.stringify(Object.entries(attributes).filter(([name, value]) => name !== MANAGED_ATTR && value !== undefined));
}

function append(doc: Document, tag: "meta" | "link", attributes: Attributes): void {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) node.setAttribute(name, value);
  node.setAttribute(MANAGED_ATTR, "");
  doc.head.append(node);
}

/**
 * Sets the title, when `head` has one, and swaps the managed `<meta>` and
 * `<link>` tags for those in `head`. A link that stays keeps its node, so a
 * stylesheet isn't fetched again. A route without `head` leaves the title as
 * it is and drops the managed tags of the route before it.
 */
export function applyHead(doc: Document, head: HeadDescriptor | undefined): void {
  if (head?.title !== undefined && doc.title !== head.title) doc.title = head.title;
  for (const node of Array.from(doc.head.querySelectorAll(`meta[${MANAGED_ATTR}]`))) node.remove();
  for (const meta of head?.meta ?? []) append(doc, "meta", meta);
  const links = new Map((head?.links ?? []).map((link) => [signature(link), link]));
  for (const node of Array.from(doc.head.querySelectorAll(`link[${MANAGED_ATTR}]`))) {
    const key = signature(Object.fromEntries(Array.from(node.attributes, (attr) => [attr.name, attr.value])));
    if (!links.delete(key)) node.remove();
  }
  for (const link of links.values()) append(doc, "link", link);
}
