// An app whose routes read typed documents through one `graphql.run` capability,
// with an adapter that keeps each result live. live-app.ssr.test.tsx renders
// it into live-app.html, and router.adapter.test.ts hydrates that page and
// navigates from it. Everything here is app code: the router knows only the
// ReadAdapter. Written with createComponent, not JSX, so both builds of Solid
// run the same code and allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, createEffect, createMemo, createSignal, Loading, merge, type Component } from "solid-js";
import { cap, defineRoute, optional, param, query, type BoundInput, type CapabilityRef, type DataRead, type InferData } from "../index.js";
import type { ClientRoute } from "../router.js";

// ---------------------------------------------------------------------------
// The app's GraphQL client.
// ---------------------------------------------------------------------------

type Variables = { readonly [name: string]: string | number };

/** A document with its result and variables, as codegen or gql.tada types one. */
export interface TypedDocument<Result, Vars extends Variables> {
  readonly text: string;
  /** Only carries the types. */
  readonly types?: (variables: Vars) => Result;
}

/** What this app's pages read instead of a DataRead. */
export interface LiveRead<Result> {
  /** The newest value, kept while the route's data loads again. */
  readonly value: () => Result | undefined;
  /** Whether the live stream has confirmed the value. */
  readonly confirmed: () => boolean;
  readonly failure: () => string | undefined;
}

/** A stand-in for a socket: one stream per operation, shared by its readers. */
export function createTransport() {
  const streams = new Map<string, Set<(value: unknown) => void>>();
  const starts: string[] = [];
  const stops: string[] = [];
  return {
    starts,
    stops,
    open: () => [...streams.keys()],
    subscribe(operation: string, listener: (value: unknown) => void): () => void {
      let listeners = streams.get(operation);
      if (listeners === undefined) {
        streams.set(operation, (listeners = new Set()));
        starts.push(operation);
      }
      const own = listeners;
      own.add(listener);
      return () => {
        own.delete(listener);
        if (own.size > 0) return;
        streams.delete(operation);
        stops.push(operation);
      };
    },
    push(operation: string, value: unknown): void {
      for (const listener of streams.get(operation) ?? []) listener(value);
    },
  };
}

export const transport = createTransport();

export const operationOf = (document: { readonly text: string }, variables: Variables): string => `${document.text} ${JSON.stringify(variables)}`;

function live<Result>(read: DataRead<unknown>, operation: string): LiveRead<Result> {
  const [pushed, setPushed] = createSignal<{ readonly value: Result } | undefined>(undefined);
  // Go ran this document, so what it sent is its result.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const sent = (): Result | undefined => read.data() as Result | undefined;
  const value = createMemo<Result | undefined>((held) => pushed()?.value ?? sent() ?? held);
  // Stays true, so loading the route's data again doesn't restart the stream.
  const seeded = createMemo<boolean>((before) => before === true || read.status() === "success");
  createEffect(seeded, (ready) =>
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    ready ? transport.subscribe(operation, (next) => setPushed({ value: next as Result })) : undefined,
  );
  return { value, confirmed: () => pushed() !== undefined, failure: () => read.error()?.message };
}

/** Declares a document in `route.data`. */
export function run<Result, Vars extends Variables>(
  document: TypedDocument<Result, Vars>,
  variables: BoundInput<Vars>,
): CapabilityRef<"graphql.run", LiveRead<Result>> {
  return cap("graphql.run", { query: document.text, variables }, (read, input) => live<Result>(read, operationOf(document, input.variables)));
}

// ---------------------------------------------------------------------------
// Its documents and routes.
// ---------------------------------------------------------------------------

export const MachineDocument: TypedDocument<{ readonly machine: { readonly name: string } }, { readonly id: string }> = { text: "machine" };
export const FleetDocument: TypedDocument<{ readonly total: number }, { readonly org: string; readonly first: number }> = { text: "fleet" };

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const line = (name: string, text: () => string): JSX.Element =>
  createComponent(
    Tag,
    merge(
      { component: "p", class: name },
      {
        get children() {
          return text();
        },
      },
    ),
  );

const fleetRoute = defineRoute({
  data: { fleet: run(FleetDocument, { org: query("org"), first: 5 }) },
  head: ({ data }) => ({ titleTemplate: `%s of ${data.fleet.value()?.total ?? "?"}` }),
});

function FleetLayout(props: { readonly data: InferData<{ route: typeof fleetRoute }>; readonly children?: JSX.Element }): JSX.Element {
  return [line("fleet", () => `${props.data.fleet.value()?.total ?? "?"} ${props.data.fleet.confirmed() ? "live" : "sent"}`), props.children];
}

const machineRoute = defineRoute({
  data: { machine: optional(run(MachineDocument, { id: param("id") })) },
  head: ({ data }) => ({ title: data.machine.value()?.machine.name ?? "Machine" }),
});

function MachinePage(props: { readonly data: InferData<{ route: typeof machineRoute }> }): JSX.Element {
  return line("machine", () => {
    const { value, confirmed, failure } = props.data.machine;
    return `${value()?.machine.name ?? failure() ?? "loading"} ${confirmed() ? "live" : "sent"}`;
  });
}

// Reads the same document inside <Loading>, so the shell doesn't wait for it.
const lazyRoute = defineRoute({ data: { machine: optional(run(MachineDocument, { id: param("id") })) } });

function LazyPage(props: { readonly data: InferData<{ route: typeof lazyRoute }> }): JSX.Element {
  return [
    line("shell", () => "shell"),
    createComponent(Loading, {
      fallback: "waiting",
      get children() {
        return line("machine", () => props.data.machine.value()?.machine.name ?? "none");
      },
    }),
  ];
}

const layouts = [{ default: FleetLayout, route: fleetRoute }];

export const routes: readonly ClientRoute[] = [
  { id: "/machines/[id]", path: "/machines/{id}", layouts, page: { default: MachinePage, route: machineRoute } },
  { id: "/about", path: "/about", layouts, page: { default: () => line("about", () => "about"), route: defineRoute({ head: { title: "About" } }) } },
  { id: "/lazy/[id]", path: "/lazy/{id}", page: { default: LazyPage, route: lazyRoute } },
  { id: "/", path: "/{$}", page: { default: () => line("home", () => "home") } },
];
