import { describe, expectTypeOf, it } from "vitest";
import { Link, useNavigate, type LinkProps, type Navigate } from "./router.js";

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
