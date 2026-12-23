// The GraphQL adapter. Routes load GraphQL through Go's `graphql`
// capability like any other data, so it streams on a cold load and comes
// over `/_data` on a navigation, and the router caches it per path. On top
// of that, this file keeps a small normalized cache: every object with a
// `__typename` and an `id` that comes in, from any view and any query, is
// merged into one entry per entity. Reads go through `live()`, so when the
// peek polls m1's cpu the background list's row for m1 moves too.
import { cap, defineClientCapability, type BoundInput, type JsonValue } from "@lunarhue/gosolid";
import { isServer } from "@solidjs/web";
import { createSignal, runWithOwner, type Signal } from "solid-js";

/** Go takes every variable as a string. */
type Variables = { readonly [name: string]: string };

/** A GraphQL document with the types of its result and variables. */
export interface Document<Result, Vars extends Variables> {
  readonly query: string;
  /** Only carries the types. */
  readonly types?: (variables: Vars) => Result;
}

/** What pages and heads read for a `gql()` key, in place of the router's DataRead. */
export interface Query<Result> {
  /** The result, with each entity's fields as new as the cache has them. */
  readonly result: () => Result | undefined;
  readonly loading: () => boolean;
  readonly error: () => Error | undefined;
}

/** Declares a document, the shape of its result and its variables. */
export const graphql = <Result, Vars extends Variables = Record<string, never>>(query: string): Document<Result, Vars> => ({ query });

/**
 * A route `data` entry that runs `document`, read as a `Query` of its result.
 * `variables` are checked against the document, and `param()` and `query()`
 * can fill them.
 */
export function gql<Result, Vars extends Variables>(document: Document<Result, Vars>, variables: BoundInput<Vars>) {
  return cap("graphql", { ...variables, query: document.query }, (read): Query<Result> => ({
    result: () => {
      const value = read.data();
      // The server ran this document, so the payload has its shape.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return value === undefined ? undefined : (live(value as JsonValue) as Result);
    },
    loading: () => read.status() === "pending",
    error: read.error,
  }));
}

type Fields = { readonly [field: string]: JsonValue };
const entities = new Map<string, Signal<Fields | undefined>>();

// Created on first use from a hydrate hook or a read, and owned by nothing,
// so it outlives the view that first saw the entity.
function entity(key: string): Signal<Fields | undefined> {
  let found = entities.get(key);
  if (found === undefined) {
    found = runWithOwner(null, () => createSignal<Fields | undefined>(undefined, { ownedWrite: true }));
    entities.set(key, found);
  }
  return found;
}

const isObject = (value: JsonValue): value is { readonly [key: string]: JsonValue } => typeof value === "object" && value !== null && !Array.isArray(value);
const keyOf = (value: { readonly [key: string]: JsonValue }): string | undefined =>
  typeof value["__typename"] === "string" && typeof value["id"] === "string" ? `${value["__typename"]}:${value["id"]}` : undefined;

// Merges the scalar fields of every entity in `value` into the cache.
function normalize(value: JsonValue): void {
  if (Array.isArray(value)) return value.forEach(normalize);
  if (!isObject(value)) return;
  const scalars: Record<string, JsonValue> = {};
  for (const [field, child] of Object.entries(value)) {
    if (typeof child === "object" && child !== null) normalize(child);
    else scalars[field] = child;
  }
  const key = keyOf(value);
  if (key !== undefined) entity(key)[1]((before) => ({ ...before, ...scalars }));
}

// The server renders straight from the payload, and its cache would be
// shared by every request in the runtime, so only the browser keeps one.
defineClientCapability("graphql", {
  hydrate(_input, payload) {
    // Go's graphql capability returns JSON.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    if (!isServer) normalize(payload as JsonValue);
  },
});

// `value` with each entity's fields replaced by the cache's newest.
function live(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(live);
  if (!isObject(value)) return value;
  const out: Record<string, JsonValue> = {};
  for (const [field, child] of Object.entries(value)) out[field] = live(child);
  const key = keyOf(value);
  const newest = key === undefined || isServer ? undefined : entity(key)[0]();
  for (const field of Object.keys(out)) if (newest?.[field] !== undefined) out[field] = newest[field];
  return out;
}
