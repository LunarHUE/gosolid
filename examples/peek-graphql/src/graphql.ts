// The GraphQL adapter. Routes load GraphQL through Go's `graphql`
// capability like any other data, so it streams on a cold load and comes
// over `/_data` on a navigation, and the router caches it per path. On top
// of that, this file keeps a small normalized cache: every object with a
// `__typename` and an `id` that comes in, from any view and any query, is
// merged into one entry per entity. Reads go through `live()`, so when the
// peek polls m1's cpu the background list's row for m1 moves too.
import { cap, defineClientCapability, type DataRead, type JsonValue, type ParamRef, type SearchRef } from "@lunarhue/solidgo";
import { isServer } from "@solidjs/web";
import { createSignal, runWithOwner, type Signal } from "solid-js";

/** A GraphQL document whose result is `Result`. */
export interface Document<Result> {
  readonly query: string;
  /** Only carries the type. */
  readonly result?: Result;
}

/** Declares a document and the shape of its result. */
export const graphql = <Result>(query: string): Document<Result> => ({ query });

/** A route `data` entry that runs `document`. Variables are strings, so `param()` and `search()` can fill them. */
export function gql<Result>(document: Document<Result>, variables: { readonly [name: string]: string | ParamRef | SearchRef } = {}) {
  return cap("graphql", { ...variables, query: document.query });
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

/** Reads a `gql()` key as its document's result, kept current by the normalized cache. */
export function useQuery<Result>(_document: Document<Result>, read: DataRead<unknown>): () => Result | undefined {
  // The server ran this document, so the payload has its shape.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return () => (read.data() === undefined ? undefined : (live(read.data() as JsonValue) as Result));
}
