// Writes route types for a small app and runs tsc over pages that import
// `./$types`, so the generated declarations are checked against the real
// @lunarhue/gosolid types.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { scanRoutes } from "./routes.js";
import { writeRouteTypes } from "./typegen.js";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(packageDir, "..", "..", "node_modules", ".bin", "tsc");

const app: Readonly<Record<string, string>> = {
  "registries.ts": `
export interface Viewer { readonly email: string }
declare module "@lunarhue/gosolid" {
  interface ServerCalls {
    "machine.get": { input: { id: string }; output: { hostname: string } };
    "machine.list": { input: { q: string; page?: string; limit: number }; output: { hostname: string }[] };
    "org.list": { input: { tab?: string }; output: { name: string }[] };
    "docs.page": { input: { slug: string }; output: { title: string } };
    graphql: { input: { query: string; id: string }; output: unknown };
  }
  interface ServerMiddleware {
    // Shaped like a rule-narrowed entry from gosolid gen.
    auth:
      | { rule: { session: "optional" }; context: { viewer: Viewer | null } }
      | { rule: { session: "required" }; context: { viewer: Viewer } };
  }
}
`,
  // An app's adapter over one server function for many documents.
  "graphql.ts": `
import { call, type BoundInput } from "@lunarhue/gosolid";
export interface Query<Result> { result(): Result | undefined; stale(): boolean }
export interface Document<Result> { readonly text: string; readonly result?: Result }
export const run = <Result>(document: Document<Result>, variables: BoundInput<{ id: string }>) =>
  call("graphql", { query: document.text, ...variables }, (read): Query<Result> => ({
    result: () => read.data() as Result | undefined,
    stale: () => read.status() === "pending",
  }));
export const Org: Document<{ name: string }> = { text: "org" };
export const Host: Document<{ cpu: number }> = { text: "host" };
`,
  // Stand in for solid-js and @solidjs/web, matching Solid 2.0 where JSX
  // lives in @solidjs/web and is NOT exported from solid-js.
  "solid-js.d.ts": `import type { JSX } from "@solidjs/web";
export type Component<P = {}> = (props: P) => JSX.Element;
export type ComponentProps<T> = T extends Component<infer P> ? P : never;
export declare const $PROXY: unique symbol;
export declare function createComponent<P>(component: Component<P>, props: P): JSX.Element;
export declare function createMemo<T>(compute: () => T): () => T;
export declare function createSignal<T>(value: T): [() => T, (value: T) => void];
export declare function isHydrating(): boolean;
export declare function omit<T, K extends keyof T>(props: T, ...keys: K[]): Omit<T, K>;
export declare function onSettled(fn: () => void): void;
export declare function untrack<T>(fn: () => T): T;
`,
  "solid-web.d.ts": `export declare namespace JSX { type Element = string | null }
export declare const isServer: boolean;
`,
  "src/routes/layout.ts": `
import type { JSX } from "@solidjs/web";
import type { LayoutProps } from "./$types";
export default (props: LayoutProps): JSX.Element => {
  const child: JSX.Element = props.children;
  return child;
};
`,
  "src/routes/(authed)/layout.ts": `
import { call, defineRoute, query } from "@lunarhue/gosolid";
import { Org, run } from "../../../graphql";
import type { LayoutProps } from "./$types";
export const route = defineRoute({
  meta: { auth: { session: "required" } },
  data: { orgs: call("org.list", { tab: query("tab") }), org: run(Org, { id: query("org") }) },
  head: ({ data, context }) => {
    // @ts-expect-error the head reads the layout's own keys, not the page's
    void data.summary;
    const org: string | undefined = data.org.result()?.name;
    return { title: org ?? data.orgs.data()?.[0]?.name ?? context.auth.viewer.email };
  },
});
export default (props: LayoutProps) => {
  const names: string[] | undefined = props.data.orgs.data()?.map((org) => org.name);
  const stale: boolean = props.data.org.stale();
  void stale;
  // @ts-expect-error the page's keys belong to the page
  const summary = props.data.summary;
  return [props.context.auth.viewer.email, names, summary, props.children].join(" ");
};
`,
  "src/routes/(authed)/machines/page.ts": `
import { call, defineRoute, query } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
export const route = defineRoute({
  data: { list: call("machine.list", { q: query("q"), page: query("page"), limit: 20 }) },
  head: { title: "Machines", meta: [{ name: "description", content: "Every machine" }] },
});
export default (props: PageProps) => {
  const hostnames: string[] | undefined = props.data.list.data()?.map((machine) => machine.hostname);
  // @ts-expect-error the layout's keys belong to the layout
  const orgs = props.data.orgs;
  return [hostnames, orgs].join(" ");
};
`,
  "src/routes/(authed)/machines/bad.ts": `
import { call, defineRoute, query } from "@lunarhue/gosolid";
// @ts-expect-error limit is a number, so a query param can't fill it
export const bad = call("machine.list", { q: "x", limit: query("limit") });
// @ts-expect-error a meta tag with a name needs content
export const noContent = defineRoute({ head: { meta: [{ name: "description" }] } });
// @ts-expect-error not a session rule
export const badRule = defineRoute({ meta: { auth: { session: "sometimes" } } });
`,
  "src/routes/(authed)/machines/[id]/page.ts": `
import * as v from "valibot";
import { call, defineRoute, param } from "@lunarhue/gosolid";
import { Host, run } from "../../../../../graphql";
import type { PageProps } from "./$types";
export const route = defineRoute({
  data: { summary: call("machine.get", { id: param("id") }), host: run(Host, { id: param("id") }) },
  search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
  head: ({ data, search }) => {
    const tab: "overview" | "logs" = search().tab;
    return { title: \`\${data.summary.data()?.hostname ?? "Machine"} \${tab}\` };
  },
});
export default (props: PageProps) => {
  const email: string = props.context.auth.viewer.email;
  const id: string = props.params.id;
  const tab: "overview" | "logs" = props.search().tab;
  const hostname: string | undefined = props.data.summary.data()?.hostname;
  const cpu: number | undefined = props.data.host.result()?.cpu;
  // @ts-expect-error the adapter's interface has no data()
  void [cpu, props.data.host.data];
  return [email, id, tab, hostname].join(" ");
};
`,
  "src/routes/(authed)/machines/error.ts": `
import type { ErrorProps } from "./$types";
export default (props: ErrorProps) => {
  const retry: () => void = props.reset;
  const message = props.error instanceof Error ? props.error.message : String(props.error);
  // @ts-expect-error the machines folder has no params of its own
  const id: string = props.params.id;
  return [message, retry, id].join(" ");
};
`,
  "src/routes/(authed)/machines/[id]/error.ts": `
import type { ErrorProps } from "./$types";
export default (props: ErrorProps) => {
  props.reset();
  const id: string = props.params.id;
  // @ts-expect-error the error is unknown until narrowed
  const message: string = props.error.message;
  return [id, message].join(" ");
};
`,
  "src/routes/(authed)/terminal/[id]/page.client.ts": `
import type { PageProps } from "./$types";
export default (props: PageProps) => {
  // The context comes from the (authed) layout.
  const email: string = props.context.auth.viewer.email;
  // @ts-expect-error Go loads no data for a page.client route
  const nothing: string = props.data.summary;
  return [email, props.params.id, nothing].join(" ");
};
`,
  "src/routes/docs/[[...slug]]/page.ts": `
import { call, defineRoute, href, param } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
export const route = defineRoute({ data: { page: call("docs.page", { slug: param("slug") }) } });
export const links: string[] = [
  href("/docs/[[...slug]]"),
  href("/docs/[[...slug]]", { params: {} }),
  href("/docs/[[...slug]]", { params: { slug: undefined } }),
  href("/docs/[[...slug]]", { params: { slug: "" } }),
  href("/docs/[[...slug]]", { params: { slug: "a/b" }, hash: "top" }),
  // @ts-expect-error the slug is a string
  href("/docs/[[...slug]]", { params: { slug: 1 } }),
];
export default (props: PageProps) => {
  // The router fills the slug in, "" on /docs.
  const slug: string = props.params.slug;
  const title: string | undefined = props.data.page.data()?.title;
  return [slug, title].join(" ");
};
`,
  "src/routes/(unauthed)/login/page.ts": `
import type { PageProps } from "./$types";
export default (props: PageProps) => {
  // @ts-expect-error no layout above this page names the auth middleware
  return props.context.auth;
};
`,
  "src/routes/(public)/layout.ts": `
import { defineRoute } from "@lunarhue/gosolid";
import type { Viewer } from "../../../registries";
import type { LayoutProps } from "./$types";
export const route = defineRoute({ meta: { auth: { session: "optional" } } });
export default (props: LayoutProps) => {
  const viewer: Viewer | null = props.context.auth.viewer;
  // @ts-expect-error the optional rule leaves the viewer nullable
  const email: string = props.context.auth.viewer.email;
  return [viewer, email].join(" ");
};
`,
  "src/routes/(public)/account/page.ts": `
import { defineRoute } from "@lunarhue/gosolid";
import type { PageProps } from "./$types";
// The page's rule wins over its layout's.
export const route = defineRoute({ meta: { auth: { session: "required" } } });
export default (props: PageProps) => {
  const email: string = props.context.auth.viewer.email;
  return email;
};
`,
  "src/registry.ts": `
import type { RouteRegistry } from "@lunarhue/gosolid";
export const id: RouteRegistry["/machines/[id]"]["params"] = { id: "m1" };
export const tab: RouteRegistry["/machines/[id]"]["search"]["tab"] = "logs";
export const none: RouteRegistry["/login"]["params"] = {};
export const list: RouteRegistry["/machines"]["params"] = {};
export const term: RouteRegistry["/terminal/[id]"]["params"] = { id: "t1" };
export const docs: RouteRegistry["/docs/[[...slug]]"]["params"] = {};
export const page: RouteRegistry["/docs/[[...slug]]"]["params"] = { slug: "a/b" };
// @ts-expect-error the route needs an id
export const missing: RouteRegistry["/machines/[id]"]["params"] = {};
// @ts-expect-error no such route
export type Nope = RouteRegistry["/nope"];
`,
};

// Inside the package, so the app resolves valibot and @lunarhue/gosolid from
// the package's own node_modules.
const text = (value: unknown): string => (typeof value === "string" ? value : "");

const root = mkdtempSync(join(packageDir, ".typegen-tsc-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("generates types that tsc accepts, with context from the layout chain and each layout's own data", () => {
  for (const [file, source] of Object.entries(app)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  }
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "es2022",
        lib: ["es2022", "dom"],
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        skipLibCheck: false,
        noEmit: true,
        types: [],
        customConditions: ["@lunarhue/source"],
        rootDirs: ["src/routes", ".gosolid/types"],
        paths: { "solid-js": ["./solid-js.d.ts"], "@solidjs/web": ["./solid-web.d.ts"] },
      },
      // tsc skips dot-folders when it expands include, so the registry is named.
      include: ["registries.ts", "src", ".gosolid/routes.gen.d.ts"],
    }),
  );
  writeRouteTypes(root, scanRoutes("src/routes", { root }), { routesDir: "src/routes", generatedDir: ".gosolid" });

  let output = "";
  try {
    execFileSync(tsc, ["-p", "tsconfig.json"], { cwd: root, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    const thrown = typeof error === "object" && error !== null ? error : {};
    const stdout = "stdout" in thrown ? text(thrown.stdout) : "";
    const stderr = "stderr" in thrown ? text(thrown.stderr) : "";
    output = `${stdout}${stderr}`.trim() || String(error);
  }
  expect(output).toBe("");
}, 60_000);
