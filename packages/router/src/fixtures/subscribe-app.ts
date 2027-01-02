// An app whose server functions have a `subscribe` hook. subscribe.ssr.test.tsx
// renders it into subscribe.html and subscribe-late.html, and
// subscribe.test.ts hydrates those pages. Written with createComponent, not
// JSX, so both builds of Solid run the same code and allocate the same
// hydration ids.
import { Dynamic, type JSX } from "@solidjs/web";
import { createComponent, Loading, merge, type Component } from "solid-js";
import { call, defineRoute, param, type DataRead } from "../index.js";
import type { ClientRoute } from "../router.js";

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

interface PageProps {
  readonly data: Readonly<Record<"live" | "plain", DataRead<string>>>;
}

const show = (read: DataRead<string>): string => `${read.data() ?? "empty"} ${read.status()}`;

// `plain` comes after `live`, so a hydration id `live` takes on one side only would show in it.
const data = { live: call("live.get", { id: param("id") }), plain: call("plain.get", { id: param("id") }) };
const route = defineRoute({
  data,
  head: (props) => ({ title: props.data.live.data() ?? "empty" }),
});
const lateRoute = defineRoute({ data });

const Page = (props: PageProps): JSX.Element => [line("live", () => show(props.data.live)), line("plain", () => show(props.data.plain))];

const LatePage = (props: PageProps): JSX.Element => [
  line("shell", () => "shell"),
  createComponent(Loading, {
    fallback: "waiting",
    get children() {
      return [line("live", () => props.data.live.data() ?? "empty"), line("plain", () => props.data.plain.data() ?? "empty")];
    },
  }),
];

export const routes: readonly ClientRoute[] = [
  { id: "/live/[id]", path: "/live/{id}", page: { default: Page, route } },
  { id: "/late/[id]", path: "/late/{id}", page: { default: LatePage, route: lateRoute } },
  { id: "/", path: "/{$}", page: { default: () => line("home", () => "home") } },
];
