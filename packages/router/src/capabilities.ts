// Client hooks for a capability. `hydrate` gets every value the server sent
// for the capability, from server rendering or a `/_data` stream, so a client
// cache such as GraphQL's can be seeded with it. `subscribe` takes a key over
// on the client: the router reads the key from the DataRead it returns instead
// of from `/_data`, which suits live queries. The server never calls it, and
// renders the loader's value.
//
// Pure TypeScript: no Solid, no DOM.
import type { CapabilityInput, CapabilityName, CapabilityOutput, DataRead, JsonValue } from "./index.js";

/** What a capability's hooks take: the registered types, or JSON for a capability Go doesn't declare. */
export type ClientCapabilityInput<Name extends string> = Name extends CapabilityName ? CapabilityInput<Name> : { readonly [key: string]: JsonValue };

/** What a capability's hooks get back: the registered output, or unknown. */
export type ClientCapabilityOutput<Name extends string> = Name extends CapabilityName ? CapabilityOutput<Name> : unknown;

/** The client side of one capability. */
export interface ClientCapabilityHooks<Input = never, Output = unknown> {
  /**
   * Gets each value the server sent for a call once, however many views show
   * it, with the call's input after params are filled in. A reload's value is
   * a new one, even when it is equal.
   */
  hydrate?(input: Input, payload: Output): void;
  /**
   * Takes the key over on the client. Runs once per view and call, inside a
   * reactive owner, and never during server rendering. The router disposes the
   * owner when the call's input changes, when the path of a page's key or a
   * param in the folder of a layout's key does, or when the view stops showing
   * the key. On a cold load the page hydrates with the server's value and
   * keeps it while this read is pending.
   */
  subscribe?(input: Input): DataRead<Output>;
}

// The registry keeps hooks of every capability together, so it erases their types.
type AnyHooks = ClientCapabilityHooks;

const registry = new Map<string, AnyHooks>();

/**
 * Registers the client hooks of the capability `name`, replacing any already
 * there. Returns a function that removes them.
 */
export function defineClientCapability<const Name extends string>(
  name: Name,
  hooks: ClientCapabilityHooks<ClientCapabilityInput<Name>, ClientCapabilityOutput<Name>>,
): () => void {
  // Callers get hooks back through getClientCapability, which is untyped by design.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const erased = hooks as unknown as AnyHooks;
  registry.set(name, erased);
  return () => {
    if (registry.get(name) === erased) registry.delete(name);
  };
}

/** The hooks registered for `name`, if any. */
export function getClientCapability(name: string): ClientCapabilityHooks<JsonValue> | undefined {
  // A hook gets the input the route declared, which is JSON once params are filled in.
  return registry.get(name);
}

/** Removes every registered hook. For tests. */
export function clearClientCapabilities(): void {
  registry.clear();
}
