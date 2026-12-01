import { afterEach, describe, expect, it, vi } from "vitest";
import { clearClientCapabilities, defineClientCapability, getClientCapability, type DataRead } from "./index.js";

afterEach(() => clearClientCapabilities());

const read: DataRead<unknown> = { data: () => undefined, status: () => "pending", error: () => undefined, retry: () => {} };

describe("defineClientCapability", () => {
  it("registers hooks by name", () => {
    const hooks = { hydrate: vi.fn<() => void>() };
    defineClientCapability("machine.get", hooks);
    expect(getClientCapability("machine.get")).toBe(hooks);
    expect(getClientCapability("graphql")).toBeUndefined();
  });

  it("replaces earlier hooks, and the returned function removes only its own", () => {
    const first = defineClientCapability("graphql", { subscribe: () => read });
    const second = { subscribe: () => read };
    const remove = defineClientCapability("graphql", second);
    first();
    expect(getClientCapability("graphql")).toBe(second);
    remove();
    expect(getClientCapability("graphql")).toBeUndefined();
  });

  it("clears every hook", () => {
    defineClientCapability("machine.get", {});
    defineClientCapability("graphql", {});
    clearClientCapabilities();
    expect(getClientCapability("machine.get")).toBeUndefined();
    expect(getClientCapability("graphql")).toBeUndefined();
  });
});
