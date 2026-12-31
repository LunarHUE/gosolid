import type { Accessor } from "solid-js";
import * as v from "valibot";
import { describe, expectTypeOf, it } from "vitest";
import { createMemoryHistory, createQueryViewHistory, type HistoryLocation, type QueryViewHistory, type RouterHistory } from "./history.js";
import type { MetaInput, StandardSchemaV1 } from "./index.js";
import {
  Link,
  useBeforeLeave,
  useLocation,
  useNavigate,
  useNavigation,
  useParams,
  usePreload,
  useRevalidator,
  useRouteMatches,
  useRouteMeta,
  useSearchParam,
  useView,
  type BeforeLeaveListener,
  type HeadDescriptor,
  type HeadLink,
  type HeadMeta,
  type CurrentSearch,
  type LinkProps,
  type Navigate,
  type NavigateHrefOptions,
  type Preload,
  type PreloadMode,
  type RouteMatchEntry,
  type RouteModule,
  type SearchUpdate,
} from "./router.js";

describe("Link", () => {
  it("requires params when the route has them", () => {
    expectTypeOf<{ to: "/machines/[id]"; params: { id: string } }>().toExtend<LinkProps<"/machines/[id]">>();
    expectTypeOf<{ to: "/machines/[id]" }>().not.toExtend<LinkProps<"/machines/[id]">>();
    expectTypeOf<{ to: "/" }>().toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/guides/[[...slug]]" }>().toExtend<LinkProps<"/guides/[[...slug]]">>();
    expectTypeOf<{ to: "/guides/[[...slug]]"; params: { slug: string } }>().toExtend<LinkProps<"/guides/[[...slug]]">>();
    expectTypeOf<{ to: "/"; class: string; target: string }>().toExtend<LinkProps<"/">>();
    // @ts-expect-error not a route
    expectTypeOf<LinkProps<"/nope">>();
    expectTypeOf(Link).toBeFunction();
  });
});

describe("useNavigate", () => {
  it("checks params and search like href", () => {
    const navigate: Navigate = useNavigate();
    expectTypeOf(navigate).toBeFunction();
    void navigate("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" }, replace: true, view: "peek" });
    void navigate("/");
    // @ts-expect-error the route needs its params
    void navigate("/machines/[id]");
    // @ts-expect-error not a tab
    void navigate("/machines/[id]", { params: { id: "m1" }, search: { tab: "metrics" } });
  });
});

describe("navigate.back", () => {
  it("takes a destination checked like href", () => {
    const navigate = useNavigate();
    expectTypeOf(navigate.canGoBack).toEqualTypeOf<() => boolean>();
    expectTypeOf(navigate.back()).toEqualTypeOf<Promise<boolean>>();
    void navigate.back("/");
    void navigate.back("/guides/[[...slug]]");
    void navigate.back({ to: "/machines/[id]", params: { id: "m1" }, search: { tab: "logs" }, hash: "top" });
    void navigate.back({ to: ".", search: {} });
    // @ts-expect-error no such route
    void navigate.back("/nope");
    // @ts-expect-error no such route
    void navigate.back({ to: "/nope" });
    // @ts-expect-error the route needs its params
    void navigate.back("/machines/[id]");
    // @ts-expect-error the route needs its params
    void navigate.back({ to: "/machines/[id]" });
    // @ts-expect-error id is missing
    void navigate.back({ to: "/machines/[id]", params: {} });
    // @ts-expect-error not a tab
    void navigate.back({ to: "/machines/[id]", params: { id: "m1" }, search: { tab: "metrics" } });
    // @ts-expect-error a click handler has to call it
    expectTypeOf(navigate.back).toExtend<(event: MouseEvent) => void>();
  });
});

describe("typed search", () => {
  it("rejects search keys on a route whose schema has none", () => {
    const navigate = useNavigate();
    // @ts-expect-error "/" has no search params
    void navigate("/", { search: { tab: "logs" } });
    // @ts-expect-error "/" has no search params
    expectTypeOf<{ to: "/"; search: { tab: "logs" } }>().toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/machines/[id]"; params: { id: string }; search: { tab: "logs" } }>().toExtend<LinkProps<"/machines/[id]">>();
    expectTypeOf<{ to: "/machines/[id]"; params: { id: string }; search: { tab: "metrics" } }>().not.toExtend<LinkProps<"/machines/[id]">>();
  });
});

describe("search updates", () => {
  it("takes . with an untyped search or updater", () => {
    const navigate = useNavigate();
    void navigate(".");
    void navigate(".", { hash: "top", view: "peek" });
    void navigate(".", { search: { page: 2 } });
    void navigate(".", {
      search: (prev) => {
        expectTypeOf(prev).toEqualTypeOf<CurrentSearch>();
        return { ...prev, page: 2, tab: undefined };
      },
      replace: true,
    });
    // @ts-expect-error . keeps the view's params
    void navigate(".", { params: { id: "m1" } });
    expectTypeOf<{ to: "."; search: (prev: CurrentSearch) => CurrentSearch; replace: true }>().toExtend<LinkProps<".">>();
    expectTypeOf<{ to: "."; params: { id: string } }>().not.toExtend<LinkProps<".">>();
  });

  it("types an explicit route's updater with its search", () => {
    const navigate = useNavigate();
    void navigate("/machines/[id]", {
      params: { id: "m1" },
      search: (prev) => {
        expectTypeOf(prev.tab).toEqualTypeOf<"overview" | "logs" | undefined>();
        return { ...prev, tab: "logs" };
      },
    });
    // @ts-expect-error not a tab
    void navigate("/machines/[id]", { params: { id: "m1" }, search: (prev) => ({ ...prev, tab: "metrics" }) });
    // @ts-expect-error the route needs its params
    void navigate("/machines/[id]", { search: (prev) => prev });
    expectTypeOf<NonNullable<NavigateHrefOptions<"/machines/[id]">["search"]>>().toEqualTypeOf<
      SearchUpdate<{ readonly tab?: "overview" | "logs" }>
    >();
  });
});

declare const sortSchema: StandardSchemaV1<"asc" | "desc" | undefined, "asc" | "desc">;

describe("useSearchParam", () => {
  it("reads the schema's output and writes it", () => {
    const [tab, setTab] = useSearchParam("tab", v.optional(v.picklist(["overview", "logs"]), "overview"));
    expectTypeOf(tab).toEqualTypeOf<Accessor<"overview" | "logs">>();
    expectTypeOf(setTab).parameter(0).toEqualTypeOf<"overview" | "logs" | undefined>();
    expectTypeOf(setTab("logs", { push: true })).toEqualTypeOf<Promise<boolean>>();
    // @ts-expect-error not a tab
    void setTab("metrics");
  });

  it("may read undefined when the schema needs a value", () => {
    const [page] = useSearchParam("page", v.pipe(v.string(), v.transform(Number)));
    expectTypeOf(page).toEqualTypeOf<Accessor<number | undefined>>();
  });

  it("takes a Standard Schema from any library", () => {
    const [read, write] = useSearchParam("sort", sortSchema);
    expectTypeOf(read).toEqualTypeOf<Accessor<"asc" | "desc">>();
    expectTypeOf(write).parameter(0).toEqualTypeOf<"asc" | "desc" | undefined>();
  });
});

describe("RouteModule", () => {
  it("takes a route head of title, template, meta and links, as tags or a function", () => {
    expectTypeOf<{ default: () => null; route: { head: () => { title: string; meta: { name: string; content: string }[] } } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: { title: string } } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: () => { title: number } } }>().not.toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: () => { titleTemplate: string; links: { rel: string; href: string }[] } } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: () => { titleTemplate: (title?: string) => string } } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: { title: string; titleTemplate: null } } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; route: { head: () => { links: { rel: string }[] } } }>().not.toExtend<RouteModule>();
    expectTypeOf<HeadDescriptor>().toEqualTypeOf<{
      readonly title?: string;
      readonly titleTemplate?: string | ((title?: string) => string) | null;
      readonly meta?: readonly HeadMeta[];
      readonly links?: readonly HeadLink[];
    }>();
  });
});

describe("view hooks", () => {
  it("return accessors", () => {
    expectTypeOf(useLocation).returns.toEqualTypeOf<Accessor<HistoryLocation>>();
    expectTypeOf(useParams<{ id: string }>).returns.toEqualTypeOf<Accessor<{ id: string }>>();
    expectTypeOf(useNavigation().state).toEqualTypeOf<Accessor<"idle" | "loading">>();
    expectTypeOf(useNavigation().target).toEqualTypeOf<Accessor<HistoryLocation | undefined>>();
    expectTypeOf(useRevalidator().revalidate).toEqualTypeOf<() => Promise<void>>();
  });

  it("lets Link take active options", () => {
    expectTypeOf<{ to: "/"; activeClass: string; inactiveClass: string; activeOptions: { exact: true; includeSearch: true } }>().toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/"; activeOptions: { exact: "yes" } }>().not.toExtend<LinkProps<"/">>();
  });
});

describe("preloading", () => {
  it("types usePreload like href", () => {
    const preload: Preload = usePreload();
    expectTypeOf(preload("/")).toEqualTypeOf<Promise<void>>();
    void preload("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" }, hash: "top", mode: "chunks" });
    void preload("/machines/[id]", { params: { id: "m1" }, mode: "all" });
    // @ts-expect-error the route needs its params
    void preload("/machines/[id]");
    // @ts-expect-error the route needs its params
    void preload("/machines/[id]", { mode: "chunks" });
    // @ts-expect-error not a mode
    void preload("/machines/[id]", { params: { id: "m1" }, mode: "viewport" });
    // @ts-expect-error not a route
    void preload("/nope");
  });

  it("lets Link take a preload mode and delay", () => {
    expectTypeOf<PreloadMode>().toEqualTypeOf<"intent" | "viewport" | "chunks" | false>();
    expectTypeOf<{ to: "/"; preload: "viewport"; preloadDelay: number }>().toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/"; preload: false }>().toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/"; preload: "hover" }>().not.toExtend<LinkProps<"/">>();
    expectTypeOf<{ to: "/"; preload: true }>().not.toExtend<LinkProps<"/">>();
  });
});

const dirty = (): boolean => true;
const ask = (): Promise<boolean> => Promise.resolve(true);

describe("useBeforeLeave", () => {
  it("takes a listener that blocks with preventDefault, sync or async", () => {
    useBeforeLeave((event) => {
      if (dirty()) event.preventDefault();
    });
    useBeforeLeave((event) => event.preventDefault(), { when: dirty, view: "peek" });
    useBeforeLeave(async (event) => {
      if (dirty() && !(await ask())) event.preventDefault();
    });
    expectTypeOf<ReturnType<BeforeLeaveListener>>().toEqualTypeOf<undefined | Promise<undefined>>();
  });

  it("refuses a listener that returns a boolean, as a guardLeave guard does", () => {
    expectTypeOf<() => boolean>().not.toExtend<BeforeLeaveListener>();
    expectTypeOf<() => Promise<boolean>>().not.toExtend<BeforeLeaveListener>();
    // @ts-expect-error a boolean would read as allow or block; call preventDefault instead
    useBeforeLeave(() => !dirty());
    // @ts-expect-error the same for a promise of one
    useBeforeLeave(async () => ask());
    // @ts-expect-error false when clean is still a boolean
    useBeforeLeave((event) => dirty() && event.preventDefault());
  });
});

describe("route meta hooks", () => {
  it("type the merged meta from AppMeta and the middleware rules", () => {
    const meta = useRouteMeta();
    expectTypeOf(meta).toEqualTypeOf<Accessor<MetaInput>>();
    expectTypeOf(meta().frame?.title).toEqualTypeOf<string | undefined>();
    expectTypeOf(meta().frame?.width).toEqualTypeOf<"sm" | "md" | "lg" | undefined>();
    expectTypeOf(meta().auth?.session).toEqualTypeOf<"required" | "optional" | undefined>();
    // @ts-expect-error not an AppMeta key or a middleware
    void meta().nope;
  });

  it("list the matched chain with each module's meta", () => {
    const matches = useRouteMatches();
    expectTypeOf(matches).toEqualTypeOf<Accessor<readonly RouteMatchEntry[]>>();
    expectTypeOf(matches()[0]?.kind).toEqualTypeOf<"layout" | "page" | undefined>();
    expectTypeOf(matches()[0]?.meta.frame?.title).toEqualTypeOf<string | undefined>();
    expectTypeOf(useView()?.matches).toEqualTypeOf<Accessor<readonly RouteMatchEntry[]> | undefined>();
    expectTypeOf(useView()?.meta).toEqualTypeOf<Accessor<MetaInput> | undefined>();
  });
});

describe("createQueryViewHistory", () => {
  it("returns a RouterHistory with its param's helpers", () => {
    const drawer = createQueryViewHistory(createMemoryHistory(), "p");
    expectTypeOf(drawer).toEqualTypeOf<QueryViewHistory>();
    expectTypeOf(drawer).toExtend<RouterHistory>();
    expectTypeOf(drawer.path()).toEqualTypeOf<string | undefined>();
    expectTypeOf(drawer.closed()).toEqualTypeOf<boolean>();
    expectTypeOf(drawer.href("/machines/m1")).toEqualTypeOf<string>();
    expectTypeOf(drawer.close({ replace: true, state: { from: "x" } })).toEqualTypeOf<Promise<boolean>>();
    // @ts-expect-error the parent is a history, not a URL
    createQueryViewHistory("/", "p");
  });
});
