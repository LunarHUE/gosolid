import { afterEach, describe, expect, it, vi } from "vitest";
import { clearCallHooks, defineCallHooks, getCallHooks, type DataRead } from "./index.js";

afterEach(() => clearCallHooks());

const read: DataRead<unknown> = { data: () => undefined, status: () => "pending", error: () => undefined, retry: () => {} };

describe("defineCallHooks", () => {
  it("registers hooks by name", () => {
    const hooks = { hydrate: vi.fn<() => void>() };
    defineCallHooks("machine.get", hooks);
    expect(getCallHooks("machine.get")).toBe(hooks);
    expect(getCallHooks("graphql")).toBeUndefined();
  });

  it("replaces earlier hooks, and the returned function removes only its own", () => {
    const first = defineCallHooks("graphql", { subscribe: () => read });
    const second = { subscribe: () => read };
    const remove = defineCallHooks("graphql", second);
    first();
    expect(getCallHooks("graphql")).toBe(second);
    remove();
    expect(getCallHooks("graphql")).toBeUndefined();
  });

  it("clears every hook", () => {
    defineCallHooks("machine.get", {});
    defineCallHooks("graphql", {});
    clearCallHooks();
    expect(getCallHooks("machine.get")).toBeUndefined();
    expect(getCallHooks("graphql")).toBeUndefined();
  });
});
