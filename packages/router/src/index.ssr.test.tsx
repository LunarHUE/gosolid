import { renderToString } from "@solidjs/web";
import { describe, expect, it } from "vitest";
import type { Machine } from "./fixtures/app.js";
import type { DataRead, DataStatus } from "./index.js";

function read<T>(value: T | undefined, status: DataStatus): DataRead<T> {
  return { data: () => value, status: () => status, error: () => undefined, retry: () => {} };
}

function Title(props: { readonly detail: DataRead<Machine> }) {
  return <h1>{props.detail.status() === "pending" ? "Loading" : props.detail.data()?.hostname}</h1>;
}

describe("server rendering", () => {
  it("renders a loaded read inline", () => {
    const html = renderToString(() => <Title detail={read<Machine>({ id: "m1", hostname: "m1.lab.internal" }, "success")} />);
    expect(html).toContain("m1.lab.internal");
  });

  it("renders a pending read without a boundary", () => {
    const html = renderToString(() => <Title detail={read<Machine>(undefined, "pending")} />);
    expect(html).toContain("Loading");
  });
});
