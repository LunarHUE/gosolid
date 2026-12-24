// An app that reads `status()` and `error()` in the server's HTML, for the cold
// load round trip: settled.ssr.test.tsx renders it through createServerEntry
// into settled-*.html, and settled.test.ts hydrates those pages. Written with
// createComponent, not JSX, so both builds of Solid run the same code and
// allocate the same hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, Loading, merge, Show, type Component } from "solid-js";
import { cap, defineRoute, optional, type DataRead } from "../index.js";
import type { ClientRoute, RouteModule } from "../router.js";

// Dynamic's props are generic over the tag.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const Tag = Dynamic as unknown as Component<Record<string, unknown>>;
const tag = (component: string, name: string, children: () => unknown): JSX.Element =>
  createComponent(
    Tag,
    merge(
      { component, class: name },
      {
        get children() {
          return children();
        },
      },
    ),
  );

const loading = (name: string, children: () => JSX.Element): JSX.Element =>
  createComponent(Loading, {
    get fallback() {
      return tag("p", `${name}-loading`, () => "loading");
    },
    get children() {
      return children();
    },
  });

interface ShowParts {
  readonly when: unknown;
  readonly fallback: JSX.Element;
  readonly children: JSX.Element;
}
// Show's children are generic over the value.
const show = (parts: ShowParts): JSX.Element => createComponent(Show as Component<ShowParts>, parts);

type Read = DataRead<{ readonly hostname: string }>;
interface AdaptedRead {
  readonly name: () => string | undefined;
  readonly state: () => string;
  readonly failure: () => string | undefined;
}

const machine = (id: string) => cap("machine.get", { id });
const adapt = (read: DataRead<unknown>): AdaptedRead => ({
  // The fixture's loaders all answer with a hostname.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  name: () => (read as Read).data()?.hostname,
  state: read.status,
  failure: () => read.error()?.message,
});

const page: RouteModule = {
  default: (props: { readonly data: { readonly bare: Read; readonly slow: Read; readonly extra: Read; readonly adapted: AdaptedRead } }) =>
    tag("article", "page", () => [
      // Status before and without the value, outside <Loading>.
      tag("p", "bare-status", () => props.data.bare.status()),
      tag("p", "bare-data", () => props.data.bare.data()?.hostname),
      show({
        get when() {
          return props.data.bare.status() === "success";
        },
        get fallback() {
          return tag("p", "bare-spinner", () => "spinner");
        },
        get children() {
          return tag("p", "bare-ready", () => "ready");
        },
      }),
      loading("slow", () => [tag("p", "slow-status", () => props.data.slow.status()), tag("p", "slow-data", () => props.data.slow.data()?.hostname)]),
      loading("extra", () =>
        show({
          get when() {
            return props.data.extra.error();
          },
          get fallback() {
            return tag("p", "extra-data", () => `${props.data.extra.data()?.hostname ?? "none"} ${props.data.extra.status()}`);
          },
          get children() {
            return tag("p", "extra-error", () => `${props.data.extra.error()?.message ?? "no error"} ${props.data.extra.status()}`);
          },
        }),
      ),
      loading("adapted", () => tag("p", "adapted", () => `${props.data.adapted.name() ?? "none"} ${props.data.adapted.state()} ${props.data.adapted.failure() ?? "no error"}`)),
    ]),
  route: defineRoute({
    data: {
      bare: machine("bare"),
      slow: machine("slow"),
      extra: optional(machine("extra")),
      adapted: optional(cap("machine.get", { id: "adapted" }, adapt)),
    },
  }),
};

const errorView: RouteModule = { default: (props: { readonly error: unknown }) => tag("p", "page-error", () => (props.error instanceof Error ? props.error.message : "no error")) };

export const routes: readonly ClientRoute[] = [
  { id: "/", path: "/", errors: [errorView], page },
];
