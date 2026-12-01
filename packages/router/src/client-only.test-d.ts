import type { JSX } from "@solidjs/web";
import { describe, expectTypeOf, it } from "vitest";
import { clientOnly, type ClientOnlyComponent } from "./index.js";

declare function Chart(props: { readonly series: readonly number[]; readonly title?: string }): JSX.Element;

describe("clientOnly", () => {
  const LazyChart = clientOnly(() => Promise.resolve({ default: Chart }));

  it("takes the loaded component's props plus fallback", () => {
    expectTypeOf(LazyChart).toEqualTypeOf<ClientOnlyComponent<typeof Chart>>();
    expectTypeOf(LazyChart).parameter(0).toExtend<{ readonly series: readonly number[]; readonly title?: string; readonly fallback?: JSX.Element }>();
    LazyChart({ series: [1, 2], fallback: "loading" });
    // @ts-expect-error series is required
    LazyChart({ fallback: "loading" });
    // @ts-expect-error series holds numbers
    LazyChart({ series: ["1"] });
  });

  it("has preload", () => {
    expectTypeOf(LazyChart.preload).returns.toEqualTypeOf<Promise<void>>();
  });

  it("takes a module with a default component export", () => {
    expectTypeOf(
      // @ts-expect-error the module has no default export
      clientOnly(() => Promise.resolve({ Chart })),
    ).toBeFunction();
  });
});
