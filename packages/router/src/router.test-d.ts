import type { Accessor } from "solid-js";
import * as v from "valibot";
import { describe, expectTypeOf, it } from "vitest";
import { Link, useNavigate, useSearchParam, type HeadDescriptor, type HeadMeta, type LinkProps, type Navigate, type RouteModule } from "./router.js";

describe("Link", () => {
  it("requires params when the route has them", () => {
    expectTypeOf<{ to: "/machines/[id]"; params: { id: string } }>().toExtend<LinkProps<"/machines/[id]">>();
    expectTypeOf<{ to: "/machines/[id]" }>().not.toExtend<LinkProps<"/machines/[id]">>();
    expectTypeOf<{ to: "/" }>().toExtend<LinkProps<"/">>();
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
});

describe("RouteModule", () => {
  it("takes a head export of title and meta", () => {
    expectTypeOf<{ default: () => null; head: () => { title: string; meta: { name: string; content: string }[] } }>().toExtend<RouteModule>();
    expectTypeOf<{ default: () => null; head: () => { title: number } }>().not.toExtend<RouteModule>();
    expectTypeOf<HeadDescriptor>().toEqualTypeOf<{ readonly title?: string; readonly meta?: readonly HeadMeta[] }>();
  });
});
