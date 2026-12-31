// @vitest-environment jsdom
// Route search schemas, useSearchParam and <head> patching in the browser.
import { Dynamic, render, type JSX } from "@solidjs/web";
import { createComponent, flush, merge, type Component } from "solid-js";
import * as v from "valibot";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StandardSchemaV1 } from "./index.js";
import {
  createMemoryHistory,
  createSharedDataCache,
  Link,
  RouterProvider,
  RouterView,
  useNavigate,
  useSearchParam,
  type BeforeLeaveListener,
  type ClientRoute,
  type RouteModule,
  type RouterHistory,
} from "./router.js";

function el(tag: string, props: Record<string, unknown>): JSX.Element {
  // Dynamic's props are generic over the tag.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return createComponent(Dynamic as unknown as Component<Record<string, unknown>>, merge({ component: tag }, props));
}

/** Answers every `/_data` request with a route that has no data. */
function emptyFetch() {
  return vi.fn<(url: string) => Promise<Response>>(() =>
    Promise.resolve(
      new Response(`${JSON.stringify({ type: "match", buildId: "b1", route: "/", params: {} })}\n${JSON.stringify({ type: "done" })}\n`, {
        headers: { "content-type": "application/x-ndjson" },
      }),
    ),
  );
}

const filterSchema = v.optional(v.picklist(["all", "open"]), "all");

function FilterReader(props: { readonly id: string }): JSX.Element {
  const [filter] = useSearchParam("filter", filterSchema);
  return el("span", {
    id: props.id,
    get children() {
      return filter();
    },
  });
}

function FilterButtons(): JSX.Element {
  const [, setFilter] = useSearchParam("filter", filterSchema);
  return [
    el("button", { id: "open", onClick: () => void setFilter("open"), children: "open" }),
    el("button", { id: "clear", onClick: () => void setFilter(undefined), children: "clear" }),
  ];
}

interface ListProps {
  readonly search: () => { readonly tab: "a" | "b"; readonly q: string };
}

const listPage: RouteModule = {
  default: (props: ListProps) => [
    el("p", {
      class: "search",
      get children() {
        return `${props.search().tab}|${props.search().q}`;
      },
    }),
    createComponent(FilterReader, { id: "first" }),
    createComponent(FilterReader, { id: "second" }),
    createComponent(FilterButtons, {}),
  ],
  route: {
    search: v.object({ tab: v.optional(v.picklist(["a", "b"]), "a"), q: v.optional(v.string(), "") }),
    head: (props: ListProps) => ({
      title: `List ${props.search().tab}`,
      meta: [
        { name: "description", content: `Tab ${props.search().tab}` },
        { property: "og:title", content: "List" },
      ],
    }),
  },
};

interface PagerSearch {
  readonly page: number;
  readonly sort: "asc" | "desc";
}

// A Standard Schema written by hand, with no library behind it. Issues name
// their key both ways the spec allows: a path segment object and a bare key.
const pagerSchema: StandardSchemaV1<unknown, PagerSearch> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate(value) {
      const fields = typeof value === "object" && value !== null ? value : {};
      const rawPage = "page" in fields ? fields.page : undefined;
      const rawSort = "sort" in fields ? fields.sort : undefined;
      const page = rawPage === undefined ? 1 : Number(rawPage);
      const sort = rawSort ?? "asc";
      const issues: StandardSchemaV1.Issue[] = [];
      if (!Number.isInteger(page) || page < 1) issues.push({ message: "bad page", path: [{ key: "page" }] });
      if (sort !== "asc" && sort !== "desc") return { issues: [...issues, { message: "bad sort", path: ["sort"] }] };
      return issues.length > 0 ? { issues } : { value: { page, sort } };
    },
  },
};

const pagerPage: RouteModule = {
  default: (props: { readonly search: () => PagerSearch }) =>
    el("p", {
      class: "pager",
      get children() {
        return `${props.search().page}|${props.search().sort}`;
      },
    }),
  route: { search: pagerSchema },
};

const next = (prev: { readonly [key: string]: unknown }) => ({ ...prev, page: Number(prev.page) + 1 });

// Moves the pager with `.` links and navigate(), keeping params its schema doesn't name.
function PagerControls(): JSX.Element {
  const navigate = useNavigate();
  return [
    createComponent(Link<".">, { to: ".", search: next, class: "next", children: "next" }),
    createComponent(Link<".">, { to: ".", search: (prev) => ({ ...prev, utm: "", sort: undefined, q: null }), class: "clear", children: "clear" }),
    createComponent(Link<".">, { to: ".", search: { page: 9 }, class: "ninth", children: "ninth" }),
    createComponent(Link<".">, { to: ".", hash: "top", class: "top", children: "top" }),
    el("button", { class: "next", onClick: () => void navigate(".", { search: next, replace: true }), children: "next" }),
    el("button", { class: "peek-next", onClick: () => void navigate(".", { search: next, view: "peek" }), children: "peek next" }),
    el("button", {
      class: "logs",
      onClick: () => void navigate("/machines/[id]", { params: { id: "m2" }, search: (prev) => ({ ...prev, tab: "logs" }) }),
      children: "logs",
    }),
  ];
}

const pagesPage: RouteModule = {
  default: (props: { readonly search: () => PagerSearch }) => [
    el("p", {
      class: "pager",
      get children() {
        return `${props.search().page}|${props.search().sort}`;
      },
    }),
    createComponent(PagerControls, {}),
  ],
  route: { search: pagerSchema },
};

// A filtered report: a calendar day read as a Date, multi-selects and a pager.
const day = v.pipe(v.string(), v.isoDate(), v.toDate());
const tagList = v.optional(v.array(v.string()), []);
const reportSchema = v.object({
  flag: v.optional(v.pipe(v.picklist(["yes", "no"]), v.transform((text) => text === "yes"))),
  from: v.optional(v.pipe(v.string(), v.toDate())),
  day: v.optional(day),
  days: v.optional(v.array(day), []),
  ids: v.optional(
    v.pipe(
      v.string(),
      v.transform((text) => text.split(",")),
    ),
  ),
  tag: tagList,
  color: v.optional(v.array(v.picklist(["red", "blue"])), []),
  status: v.optional(v.union([v.string(), v.array(v.string())])),
  page: v.optional(v.pipe(v.string(), v.toNumber()), "1"),
});

const iso = (date: Date | undefined): string => date?.toISOString() ?? "none";
const jan15 = new Date("2026-01-15T00:00:00.000Z");

const reportPage: RouteModule = {
  default: (props: { readonly search: () => v.InferOutput<typeof reportSchema> }) => {
    const navigate = useNavigate();
    // RouteRegistry has no /report here.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const report = "/report" as ".";
    const [since, setSince] = useSearchParam("since", v.optional(v.pipe(v.string(), v.toDate())));
    const [tags, setTags] = useSearchParam("tags", tagList);
    return [
      el("p", {
        class: "report",
        get children() {
          const { from, day: on, days, ids, tag, color, status, page } = props.search();
          return JSON.stringify({ from: iso(from), day: iso(on), days: days.map(iso), ids, tag, color, status, page });
        },
      }),
      el("p", {
        class: "params",
        get children() {
          return JSON.stringify({ since: iso(since()), tags: tags() });
        },
      }),
      createComponent(Link<".">, { to: ".", search: (prev) => ({ ...prev, page: 2 }), class: "second", children: "2" }),
      createComponent(Link<".">, { to: ".", search: { from: jan15, tag: ["red"] }, class: "filter", children: "filter" }),
      el("button", { class: "route", onClick: () => void navigate(report, { search: (prev) => ({ ...prev, page: 2 }) }), children: "2" }),
      el("button", {
        class: "add-tag",
        onClick: () =>
          void navigate(".", {
            search: (prev) => {
              if (Array.isArray(prev.tag)) prev.tag.push("new");
              return { ...prev };
            },
          }),
        children: "add",
      }),
      el("button", { class: "since", onClick: () => void setSince(jan15), children: "since" }),
      el("button", { class: "tags", onClick: () => void setTags(["red"]), children: "tags" }),
    ];
  },
  route: { search: reportSchema },
};

const brandLayout: RouteModule = {
  default: (props: { readonly children: JSX.Element }) => props.children,
  route: {
    head: {
      titleTemplate: "%s | Acme",
      meta: [{ name: "description", content: "Acme" }],
      links: [{ rel: "stylesheet", href: "/brand.css" }],
    },
  },
};

const docsPage = (name: string): RouteModule => ({
  default: () => el("p", { class: "doc", children: name }),
  route: {
    head: () => ({
      title: name,
      meta: [{ name: "description", content: `About ${name}` }],
      links: [{ rel: "canonical", href: `https://acme.test/docs/${name}` }],
    }),
  },
});

const shareLayout: RouteModule = {
  default: (props: { readonly children: JSX.Element }) => props.children,
  route: { head: { meta: [{ property: "og:image", content: "/acme-1.png" }, { property: "og:image", content: "/acme-2.png" }] } },
};

const sharePage = (name: string, languages: readonly string[]): RouteModule => ({
  default: () => el("p", { children: name }),
  route: {
    head: {
      meta: [{ property: "og:image", content: `/${name}-1.png` }, { property: "og:image", content: `/${name}-2.png` }],
      links: languages.map((hreflang) => ({ rel: "alternate", hreflang, href: "/en" })),
    },
  },
});

const routes: readonly ClientRoute[] = [
  { id: "/list", path: "/list", page: listPage },
  { id: "/pager", path: "/pager", page: pagerPage },
  { id: "/pages", path: "/pages", page: pagesPage },
  { id: "/report", path: "/report", page: reportPage },
  { id: "/machines/[id]", path: "/machines/{id}", page: { default: () => el("p", { class: "machine", children: "machine" }) } },
  { id: "/docs/a", path: "/docs/a", layouts: [brandLayout], page: docsPage("a") },
  { id: "/docs/b", path: "/docs/b", layouts: [brandLayout], page: docsPage("b") },
  { id: "/shared/a", path: "/shared/a", layouts: [shareLayout], page: sharePage("a", ["x-default"]) },
  { id: "/shared/b", path: "/shared/b", layouts: [shareLayout], page: sharePage("b", ["en", "x-default"]) },
  { id: "/shared", path: "/shared", layouts: [shareLayout], page: { default: () => el("p", { children: "shared" }) } },
  { id: "/plain", path: "/plain", page: { default: () => el("p", { class: "plain", children: "plain" }) } },
];

function mount(options: { page: RouterHistory; peek?: RouterHistory }) {
  const container = document.createElement("div");
  document.body.append(container);
  const fetch = emptyFetch();
  const dispose = render(
    () =>
      createComponent(RouterProvider, {
        routes,
        cache: createSharedDataCache({ fetch }),
        get children() {
          const views = [el("section", { id: "page", children: createComponent(RouterView, { history: options.page }) })];
          if (options.peek !== undefined) {
            views.push(el("section", { id: "peek", children: createComponent(RouterView, { name: "peek", history: options.peek, skipLayout: true }) }));
          }
          return views;
        },
      }),
    container,
  );
  const find = (selector: string): Element | null => container.querySelector(selector);
  return {
    find,
    text: (selector: string): string => find(selector)?.textContent ?? "",
    click: (selector: string): void => container.querySelector<HTMLButtonElement>(selector)?.click(),
    dispose: () => {
      dispose();
      container.remove();
    },
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flush();
  }
}

afterEach(() => {
  document.head.replaceChildren();
  document.title = "";
});

/** A `<meta>` the app wrote itself. */
function userMeta(): HTMLMetaElement {
  const meta = document.createElement("meta");
  meta.name = "author";
  meta.content = "the app";
  document.head.append(meta);
  return meta;
}

/** The router's `<link>` tags, as `rel=href`. */
function managedLinks(): string[] {
  return Array.from(document.head.querySelectorAll("link[data-gosolid-head]"), (link) => `${link.getAttribute("rel")}=${link.getAttribute("href")}`);
}

/** The router's `<meta>` tags, as `name=content`. */
function managed(): string[] {
  return Array.from(
    document.head.querySelectorAll("meta[data-gosolid-head]"),
    (meta) => `${meta.getAttribute("name") ?? meta.getAttribute("property")}=${meta.getAttribute("content")}`,
  );
}

describe("route search", () => {
  it("parses the query with the schema's defaults", async () => {
    const view = mount({ page: createMemoryHistory(["/list"]) });
    await settle();
    expect(view.text("p.search")).toBe("a|");
    view.dispose();

    const given = mount({ page: createMemoryHistory(["/list?tab=b&q=disk"]) });
    await settle();
    expect(given.text("p.search")).toBe("b|disk");
    given.dispose();
  });

  it("falls back to the default for a bad param and keeps the good ones", async () => {
    const view = mount({ page: createMemoryHistory(["/list?tab=zzz&q=disk"]) });
    await settle();
    expect(view.text("p.search")).toBe("a|disk");
    view.dispose();
  });

  it("parses with a plain Standard Schema, no Valibot", async () => {
    const view = mount({ page: createMemoryHistory(["/pager?page=3&sort=desc"]) });
    await settle();
    expect(view.text("p.pager")).toBe("3|desc");
    view.dispose();

    const bad = mount({ page: createMemoryHistory(["/pager?page=zero&sort=desc"]) });
    await settle();
    expect(bad.text("p.pager")).toBe("1|desc");
    bad.dispose();

    const both = mount({ page: createMemoryHistory(["/pager?page=2&sort=sideways"]) });
    await settle();
    expect(both.text("p.pager")).toBe("2|asc");
    both.dispose();
  });

  it("updates props.search() in place when the query changes", async () => {
    const page = createMemoryHistory(["/list"]);
    const view = mount({ page });
    await settle();
    const node = view.find("p.search");

    await page.push("/list?tab=b");
    await settle();
    expect(view.text("p.search")).toBe("b|");
    expect(view.find("p.search")).toBe(node);
    view.dispose();
  });
});

describe("useSearchParam", () => {
  it("reads one param, with the schema's default for a missing or bad value", async () => {
    const view = mount({ page: createMemoryHistory(["/list?filter=bogus"]) });
    await settle();
    expect(view.text("#first")).toBe("all");
    view.dispose();
  });

  it("writes through the view's history and updates every reader", async () => {
    const page = createMemoryHistory(["/list?tab=b#top"]);
    const view = mount({ page });
    await settle();
    expect([view.text("#first"), view.text("#second")]).toEqual(["all", "all"]);

    view.click("#open");
    await settle();
    expect([view.text("#first"), view.text("#second")]).toEqual(["open", "open"]);
    // Replaced, keeping the rest of the URL, and the route's own search still parses.
    expect(page.location()).toMatchObject({ pathname: "/list", search: "?tab=b&filter=open", hash: "#top", idx: 0 });
    expect(view.text("p.search")).toBe("b|");

    view.click("#clear");
    await settle();
    expect(page.location().search).toBe("?tab=b");
    expect(view.text("#first")).toBe("all");
    view.dispose();
  });

  it("goes through beforeLeave", async () => {
    const page = createMemoryHistory(["/list"]);
    const view = mount({ page });
    await settle();
    const guard = vi.fn<BeforeLeaveListener>((event) => event.preventDefault());
    page.beforeLeave(guard);

    view.click("#open");
    await settle();
    expect(guard).toHaveBeenCalledTimes(1);
    expect(page.location().search).toBe("");
    expect(view.text("#first")).toBe("all");
    view.dispose();
  });
});

const hrefOf = (view: ReturnType<typeof mount>, selector: string): string | null | undefined => view.find(selector)?.getAttribute("href");

describe("search updates", () => {
  it("builds . links from the view's location and follows it", async () => {
    const page = createMemoryHistory(["/pages?page=2&utm=x#old"]);
    const view = mount({ page });
    await settle();
    // The schema's page and sort over the raw query, so utm stays; the hash goes.
    expect(hrefOf(view, "a.next")).toBe("/pages?page=3&utm=x&sort=asc");
    expect(hrefOf(view, "a.clear")).toBe("/pages?page=2");
    expect(hrefOf(view, "a.ninth")).toBe("/pages?page=9");
    expect(hrefOf(view, "a.top")).toBe("/pages?page=2&utm=x#top");

    view.find("a.next")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    await settle();
    expect(page.location()).toMatchObject({ pathname: "/pages", search: "?page=3&utm=x&sort=asc", hash: "", idx: 1 });
    expect(view.text("p.pager")).toBe("3|asc");
    expect(hrefOf(view, "a.next")).toBe("/pages?page=4&utm=x&sort=asc");
    view.dispose();
  });

  it("navigates to . with a search updater, replacing the entry", async () => {
    const page = createMemoryHistory(["/pages?page=2&sort=desc&utm=x"]);
    const view = mount({ page });
    await settle();
    view.click("button.next");
    await settle();
    expect(page.location()).toMatchObject({ pathname: "/pages", search: "?page=3&sort=desc&utm=x", idx: 0 });
    // Twice before the view moves: each call starts from the history entry.
    view.click("button.next");
    view.click("button.next");
    await settle();
    expect(page.location().search).toBe("?page=5&sort=desc&utm=x");
    expect(view.text("p.pager")).toBe("5|desc");
    view.dispose();
  });

  it("moves a named view from its own location", async () => {
    const page = createMemoryHistory(["/pages?page=5"]);
    const peek = createMemoryHistory(["/pages?page=2"]);
    const view = mount({ page, peek });
    await settle();
    expect(hrefOf(view, "#peek a.next")).toBe("/pages?page=3&sort=asc");

    // From the page view, by name.
    view.click("#page button.peek-next");
    await settle();
    expect(peek.location().search).toBe("?page=3&sort=asc");
    expect(page.location().search).toBe("?page=5");

    // From inside the peek, its nearest view.
    view.click("#peek button.next");
    await settle();
    expect(peek.location()).toMatchObject({ search: "?page=4&sort=asc", idx: 1 });
    expect(view.text("#peek p.pager")).toBe("4|asc");
    expect(page.location().search).toBe("?page=5");
    view.dispose();
  });

  it("hands an explicit route's updater the current search", async () => {
    const page = createMemoryHistory(["/pages?page=3&utm=x"]);
    const view = mount({ page });
    await settle();
    view.click("button.logs");
    await settle();
    expect(page.location()).toMatchObject({ pathname: "/machines/m2", search: "?page=3&utm=x&sort=asc&tab=logs" });
    expect(view.text("p.machine")).toBe("machine");
    view.dispose();
  });
});

const followLink = async (view: ReturnType<typeof mount>, selector: string): Promise<void> => {
  view.find(selector)?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
  await settle();
};

const read = (view: ReturnType<typeof mount>, selector = "p.report"): Record<string, unknown> =>
  // The page writes an object.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  JSON.parse(view.text(selector)) as Record<string, unknown>;

describe("transformed dates and one-item arrays", () => {
  it("reads one value as a one-item array on a direct load, only where the schema wants one", async () => {
    const view = mount({ page: createMemoryHistory(["/report?tag=red&color=blue&status=open&days=2026-01-15&tags=red&page=3"]) });
    await settle();
    expect(read(view)).toEqual({
      from: "none",
      day: "none",
      days: [jan15.toISOString()],
      tag: ["red"],
      color: ["blue"],
      status: "open",
      page: 3,
    });
    expect(read(view, "p.params")).toEqual({ since: "none", tags: ["red"] });
    view.dispose();
  });

  it("still drops a bad param, and keeps a one-item array beside it", async () => {
    const view = mount({ page: createMemoryHistory(["/report?tag=red&color=green&from=never"]) });
    await settle();
    expect(read(view)).toMatchObject({ from: "none", tag: ["red"], color: [] });
    view.dispose();
  });

  it("writes a Date and a one-item array from a link so they read back", async () => {
    const page = createMemoryHistory(["/report"]);
    const view = mount({ page });
    await settle();
    expect(hrefOf(view, "a.filter")).toBe("/report?from=2026-01-15T00%3A00%3A00.000Z&tag=red");
    await followLink(view, "a.filter");
    expect(read(view)).toMatchObject({ from: jan15.toISOString(), tag: ["red"] });
    view.dispose();
  });

  it("writes a Date and a one-item array from setters so they read back", async () => {
    const page = createMemoryHistory(["/report"]);
    const view = mount({ page });
    await settle();
    view.click("button.since");
    await settle();
    view.click("button.tags");
    await settle();
    expect(page.location().search).toBe("?since=2026-01-15T00%3A00%3A00.000Z&tags=red");
    expect(read(view, "p.params")).toEqual({ since: jan15.toISOString(), tags: ["red"] });
    view.dispose();
  });

  it.each(["a.second", "button.route"])("keeps the query's own text for values %s carries over", async (selector) => {
    const page = createMemoryHistory(["/report?from=2026-01-15&day=2026-01-15&days=2026-01-15&ids=a,b&tag=red&utm=x&flag=yes"]);
    const view = mount({ page });
    await settle();
    const before = read(view);
    await followLink(view, selector);
    const query = new URLSearchParams(page.location().search);
    expect(Object.fromEntries(query)).toEqual({
      from: "2026-01-15",
      day: "2026-01-15",
      days: "2026-01-15",
      ids: "a,b",
      tag: "red",
      utm: "x",
      flag: "yes",
      page: "2",
    });
    expect(read(view)).toEqual({ ...before, page: 2 });
    view.dispose();
  });

  it("writes an array the updater changed in place", async () => {
    const page = createMemoryHistory(["/report?tag=red"]);
    const view = mount({ page });
    await settle();
    view.click("button.add-tag");
    await settle();
    expect(read(view)).toMatchObject({ tag: ["red", "new"] });
    view.dispose();
  });
});

describe("head", () => {
  it("sets the title and managed meta, and follows the page's props", async () => {
    const own = userMeta();
    const page = createMemoryHistory(["/list?tab=b"]);
    const view = mount({ page });
    await settle();
    expect(document.title).toBe("List b");
    expect(managed()).toEqual(["description=Tab b", "og:title=List"]);

    await page.replace("/list?tab=a");
    await settle();
    expect(document.title).toBe("List a");
    expect(managed()).toEqual(["description=Tab a", "og:title=List"]);
    expect(own.isConnected).toBe(true);
    expect(own.content).toBe("the app");
    view.dispose();
  });

  it("drops the managed meta on a route without head and puts the document's title back", async () => {
    const own = userMeta();
    const page = createMemoryHistory(["/list"]);
    const view = mount({ page });
    await settle();

    await page.push("/plain");
    await settle();
    expect(managed()).toEqual([]);
    expect(document.title).toBe("");
    expect(own.isConnected).toBe(true);
    view.dispose();
  });

  it("leaves the page's head alone when a peek opens", async () => {
    const peek = createMemoryHistory(["/plain"]);
    const view = mount({ page: createMemoryHistory(["/plain"]), peek });
    await settle();
    document.title = "Page";

    await peek.push("/list?tab=b");
    await settle();
    expect(view.text("#peek p.search")).toBe("b|");
    expect(document.title).toBe("Page");
    expect(managed()).toEqual([]);
    view.dispose();
  });

  it("wraps the page's title in the layout's template and patches links on navigation", async () => {
    const page = createMemoryHistory(["/docs/a"]);
    const view = mount({ page });
    await settle();
    expect(document.title).toBe("a | Acme");
    expect(managed()).toEqual(["description=About a"]);
    expect(managedLinks()).toEqual(["stylesheet=/brand.css", "canonical=https://acme.test/docs/a"]);
    const stylesheet = document.head.querySelector('link[rel="stylesheet"]');

    await page.push("/docs/b");
    await settle();
    expect(document.title).toBe("b | Acme");
    expect(managedLinks()).toEqual(["stylesheet=/brand.css", "canonical=https://acme.test/docs/b"]);
    // A link both routes have keeps its node, so the stylesheet isn't fetched again.
    expect(document.head.querySelector('link[rel="stylesheet"]')).toBe(stylesheet);

    await page.push("/plain");
    await settle();
    expect(managedLinks()).toEqual([]);
    expect(managed()).toEqual([]);
    expect(document.title).toBe("");
    view.dispose();
  });
});

function linkLanguages(): (string | null)[] {
  return Array.from(document.head.querySelectorAll("link"), (link) => link.getAttribute("hreflang"));
}

describe("repeated head tags on navigation", () => {
  it("shows each page's own in order, and the layout's where a page has none", async () => {
    const page = createMemoryHistory(["/shared/a"]);
    const view = mount({ page });
    await settle();
    expect(managed()).toEqual(["og:image=/a-1.png", "og:image=/a-2.png"]);
    expect(linkLanguages()).toEqual(["x-default"]);
    await page.push("/shared/b");
    await settle();
    expect(managed()).toEqual(["og:image=/b-1.png", "og:image=/b-2.png"]);
    expect(linkLanguages()).toEqual(["en", "x-default"]);
    await page.push("/shared");
    await settle();
    expect(managed()).toEqual(["og:image=/acme-1.png", "og:image=/acme-2.png"]);
    expect(linkLanguages()).toEqual([]);
    view.dispose();
  });
});
