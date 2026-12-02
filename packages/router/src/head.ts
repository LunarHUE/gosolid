// `<head>` tags from the `head` of a route's layouts and page. On the
// server the router hands them to Solid's useHead, which writes them into the
// document's `<head>`. On the client it patches `document.title` and the
// `<meta>` and `<link>` tags it owns, which carry MANAGED_ATTR, so tags the app
// wrote itself are never touched.
//
// No Solid here: router.ts does the wiring.

/**
 * One `<meta>` tag, as its attributes. Each shape is a real kind of `<meta>`:
 * `{ name, content }`, `{ property, content }` for Open Graph,
 * `{ "http-equiv", content }` or `{ charset }`. Common values autocomplete,
 * and any other string still passes.
 */
export type HeadMeta =
  | {
      readonly name:
        | "description"
        | "robots"
        | "viewport"
        | "theme-color"
        | "author"
        | "twitter:card"
        | "twitter:title"
        | "twitter:description"
        | "twitter:image"
        | (string & {});
      readonly content: string;
      readonly media?: string;
    }
  | {
      readonly property: "og:title" | "og:description" | "og:image" | "og:url" | "og:type" | "og:site_name" | (string & {});
      readonly content: string;
    }
  | { readonly "http-equiv": "refresh" | "content-security-policy" | "x-ua-compatible" | (string & {}); readonly content: string }
  | { readonly charset: "utf-8" | (string & {}) };

/**
 * One `<link>` tag, as its attributes: `{ rel: "canonical", href: "https://..." }`.
 * Common `rel` values and attributes autocomplete; any other attribute is a
 * string too.
 */
export type HeadLink = {
  readonly rel:
    | "canonical"
    | "icon"
    | "apple-touch-icon"
    | "stylesheet"
    | "preload"
    | "preconnect"
    | "dns-prefetch"
    | "manifest"
    | "alternate"
    | (string & {});
  readonly href: string;
  readonly as?: "script" | "style" | "font" | "image" | "fetch" | "document" | (string & {});
  readonly type?: string;
  readonly sizes?: string;
  readonly media?: string;
  readonly crossorigin?: "anonymous" | "use-credentials" | "";
  readonly hreflang?: string;
  readonly title?: string;
  readonly [attribute: string]: string;
};

/** A route's `head`, or what its `head` function returns. */
export interface HeadDescriptor {
  readonly title?: string;
  /**
   * Wraps the titles of the routes nested inside this one: `"%s | Acme"`, or a
   * function of the title. A layout sets it, and its pages give only `title`.
   */
  readonly titleTemplate?: string | ((title: string) => string);
  readonly meta?: readonly HeadMeta[];
  readonly links?: readonly HeadLink[];
}

/** Marks the `<meta>` and `<link>` tags the router wrote. */
export const MANAGED_ATTR = "data-solidgo-head";

type Tag = { tag: "title" | "meta" | "link"; props: Attributes };

/** A tag's attributes, as name to value. */
type Attributes = { readonly [name: string]: string };

function applyTemplate(template: HeadDescriptor["titleTemplate"], title: string): string {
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
 * Meta and links add up; a deeper tag replaces one with the same `name`,
 * `property` or `http-equiv`, and a deeper canonical link replaces the outer.
 * Undefined when no level has a head.
 */
export function mergeHeads(heads: readonly (HeadDescriptor | undefined)[]): HeadDescriptor | undefined {
  let title: string | undefined;
  let template: HeadDescriptor["titleTemplate"];
  const meta: HeadMeta[] = [];
  const links: HeadLink[] = [];
  let any = false;
  for (const head of heads) {
    if (head === undefined) continue;
    any = true;
    if (head.title !== undefined) title = applyTemplate(template, head.title);
    if (head.titleTemplate !== undefined) template = head.titleTemplate;
    meta.push(...(head.meta ?? []));
    links.push(...(head.links ?? []));
  }
  if (!any) return undefined;
  return { ...(title === undefined ? {} : { title }), meta: byKey(meta, metaKey), links: byKey(links, linkKey) };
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
  return JSON.stringify(Object.entries(attributes).filter(([name]) => name !== MANAGED_ATTR));
}

function append(doc: Document, tag: "meta" | "link", attributes: Attributes): void {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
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
