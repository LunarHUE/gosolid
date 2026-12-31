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

type Tag = { tag: "title" | "meta" | "link"; props: Attributes; key?: string };

/** A tag's attributes, as name to value. An undefined one is left out, as on the server. */
type Attributes = { readonly [name: string]: string | undefined };

type TitleTemplate = NonNullable<HeadDescriptor["titleTemplate"]>;

function applyTemplate(template: TitleTemplate | undefined, title: string): string {
  if (template === undefined) return title;
  return typeof template === "function" ? template(title) : template.split("%s").join(title);
}

// A tag nested deeper replaces the ones with the same key.
function metaKey(meta: Attributes): string | undefined {
  // The space keeps it apart from a tag named "charset".
  return meta["name"] ?? meta["property"] ?? meta["http-equiv"] ?? (meta["charset"] && " charset");
}

function linkKey(link: HeadLink): string {
  return link.rel === "canonical" ? "canonical" : JSON.stringify([link.rel, link.href, link.hreflang]);
}

// The same within one level, where `property` tags repeat, as `og:image` does,
// and a `theme-color` can have one tag for each `media`.
function ownMetaKey(meta: Attributes): string | undefined {
  const key = metaKey(meta);
  if (key === undefined || (meta["property"] !== undefined && !/^og:(title|type|url|description|site_name|determiner|locale)$/.test(key))) return undefined;
  return JSON.stringify([key, meta["media"]]);
}

function ownLinkKey(link: HeadLink): string {
  // Sort fresh keys so attribute order does not affect identity.
  // oxlint-disable-next-line unicorn/no-array-sort
  return link.rel === "canonical" ? "canonical" : JSON.stringify(link, Object.keys(link).sort());
}

// Adds a level's tags after the outer ones, less those with a `key` of the
// level's. In the level itself, the last tag with an `ownKey` wins.
function addLevel<T>(outer: readonly T[], level: readonly T[], key: (item: T) => string | undefined, ownKey: (item: T) => string | undefined): T[] {
  const replaced = new Set(level.map(key));
  replaced.delete(undefined);
  const own = new Map<unknown, T>();
  for (const item of level) {
    const k = ownKey(item) ?? {};
    own.delete(k);
    own.set(k, item);
  }
  return [...outer.filter((item) => !replaced.has(key(item))), ...own.values()];
}

/**
 * Folds the heads of a route's layouts and page, outermost first, into one.
 * The innermost title wins, wrapped by the nearest `titleTemplate` above it.
 * A template wraps the titles nested below its level, not its own level's
 * title. A level with `titleTemplate: null` opts itself and the levels below
 * it out of the templates above. When no level at or below a function
 * template sets a title, the title is what the template returns for
 * `undefined`. Meta and links add up; a deeper tag replaces every outer
 * one with the same `name`, `property` or `http-equiv`, a deeper canonical
 * link replaces the outer, and any other deeper link replaces one with the
 * same `rel`, `href` and `hreflang`. Within one level, the last tag with the
 * same `name` and `media`, or the same `http-equiv`, wins. Repeatable properties
 * stay in order. Undefined when no level has a head.
 */
export function mergeHeads(heads: readonly (HeadDescriptor | undefined)[]): HeadDescriptor | undefined {
  let title: string | undefined;
  let template: TitleTemplate | undefined;
  // Whether a title at or below the level of `template` has been seen.
  let titled = true;
  let meta: readonly HeadMeta[] = [];
  let links: readonly HeadLink[] = [];
  const given = heads.filter((head) => head !== undefined);
  if (given.length === 0) return undefined;
  for (const head of given) {
    if (head.titleTemplate === null) template = undefined;
    if (head.title !== undefined) {
      title = applyTemplate(template, head.title);
      titled = true;
    }
    if (head.titleTemplate !== undefined && head.titleTemplate !== null) {
      template = head.titleTemplate;
      titled = head.title !== undefined;
    }
    meta = addLevel(meta, head.meta ?? [], metaKey, ownMetaKey);
    links = addLevel(links, head.links ?? [], linkKey, ownLinkKey);
  }
  if (!titled && typeof template === "function") title = template(undefined);
  return { ...(title === undefined ? {} : { title }), meta, links };
}

// What Solid's useHead tells tags apart by when they have no `key`, less the
// `media`, `sizes` and `type` it also looks at on some.
function identity(props: Attributes): string {
  return JSON.stringify([props["name"], props["property"], props["http-equiv"], props["rel"], props["rel"]?.endsWith("icon") === true || props["href"]]);
}

/**
 * The tags useHead renders on the server for `head`. Solid writes the tags of
 * one identity together, where the first one is, which would part an
 * `og:image` from the `og:image:width` after it. So a repeat that doesn't
 * directly follow its like gets a `key`, and the order stays that of `head`.
 */
export function headTags(head: HeadDescriptor | undefined): Tag[] {
  if (head === undefined) return [];
  const tags: Tag[] = [];
  if (head.title !== undefined) tags.push({ tag: "title", props: { children: head.title } });
  const seen = new Set<string>();
  let last: string | undefined;
  let key: string | undefined;
  const add = (tag: "meta" | "link", attributes: Attributes): void => {
    const id = identity(attributes);
    if (id !== last) key = seen.has(id) ? `${id}#${tags.length}` : undefined;
    seen.add(id);
    last = id;
    const added: Tag = { tag, props: { ...attributes, [MANAGED_ATTR]: "" } };
    if (key !== undefined) added.key = key;
    tags.push(added);
  };
  for (const meta of head.meta ?? []) add("meta", meta);
  for (const link of head.links ?? []) add("link", link);
  return tags;
}

function create<Name extends "meta" | "link">(doc: Document, tag: Name, attributes: Attributes): HTMLElementTagNameMap[Name] {
  const node = doc.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined) node.setAttribute(name, value);
  node.setAttribute(MANAGED_ATTR, "");
  return node;
}

interface TitleState {
  /** The `<title>` the document has when no route sets one. */
  readonly initial: string;
  /** Whether the last head applied set the title. */
  titled: boolean;
}

const titleStates = new WeakMap<Document, TitleState>();

// Solid's server marks a title from `useHead` with data-dh, and keeps the text
// of the `<title>` it replaced, if the document had one, in data-dhf.
function initialTitle(doc: Document): string {
  const served = doc.head.querySelector("title[data-dh]");
  return served === null ? doc.title : (served.getAttribute("data-dhf") ?? "");
}

function applyTitle(doc: Document, title: string | undefined): void {
  let state = titleStates.get(doc);
  if (state === undefined) {
    state = { initial: initialTitle(doc), titled: false };
    titleStates.set(doc, state);
  }
  // From one untitled head to the next, the title may be one the app set itself.
  const next = title ?? (state.titled ? state.initial : undefined);
  state.titled = title !== undefined;
  if (next !== undefined && doc.title !== next) doc.title = next;
}

/**
 * Sets the title and swaps the managed `<meta>` and
 * `<link>` tags for those in `head`. A link that stays keeps its node, so a
 * stylesheet isn't fetched again. Links end up in the order of `head`, except
 * that a stylesheet never moves, since that would fetch it again. A route
 * without `head` drops the managed tags of the route before it. One without a
 * title puts back the document's own `<title>`, as a cold load of it shows.
 */
export function applyHead(doc: Document, head: HeadDescriptor | undefined): void {
  applyTitle(doc, head?.title);
  for (const node of Array.from(doc.head.querySelectorAll(`meta[${MANAGED_ATTR}]`))) node.remove();
  for (const meta of head?.meta ?? []) doc.head.append(create(doc, "meta", meta));
  const stale = new Set(doc.head.querySelectorAll<HTMLLinkElement>(`link[${MANAGED_ATTR}]`));
  const links = (head?.links ?? []).map((link) => {
    const node = create(doc, "link", link);
    // isEqualNode ignores the order of attributes.
    const old = [...stale].find((candidate) => candidate.isEqualNode(node));
    if (old === undefined) return node;
    stale.delete(old);
    return old;
  });
  for (const node of stale) node.remove();
  // Last to first, so each link goes before the one that follows it.
  let next: Element | null = null;
  // toReversed is newer than the lib the package targets.
  // oxlint-disable-next-line unicorn/no-array-reverse
  for (const node of links.reverse()) {
    const misplaced = next !== null && !/stylesheet/i.test(node.rel) && node.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_PRECEDING;
    if (!node.isConnected || misplaced) doc.head.insertBefore(node, next);
    next = node;
  }
}
