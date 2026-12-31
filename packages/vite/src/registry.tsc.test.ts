// Runs the generated RouteRegistry through the real tsc in small apps with
// typed wrappers of their own. The apps mark what must fail with @ts-expect-error.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { buildRouteManifest, type JsonValue } from "./manifest.js";
import { scanRoutes } from "./routes.js";
import { writeRouteTypes } from "./typegen.js";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const tscBin = join(packageDir, "..", "..", "node_modules", ".bin", "tsc");

type Files = Readonly<Record<string, string>>;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function write(root: string, files: Files): void {
  for (const [file, source] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  }
}

/** Writes an app and its generated types. It sits inside the package, to resolve valibot, Solid and @lunarhue/gosolid. */
function createApp(files: Files): string {
  const root = mkdtempSync(join(packageDir, ".typegen-tsc-"));
  roots.push(root);
  write(root, files);
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "es2022",
        lib: ["es2022", "dom", "dom.iterable"],
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        skipLibCheck: false,
        noEmit: true,
        types: [],
        jsx: "preserve",
        jsxImportSource: "@solidjs/web",
        customConditions: ["@lunarhue/source"],
        rootDirs: ["src/routes", ".gosolid/types"],
      },
      include: ["src", ".gosolid/routes.gen.d.ts"],
    }),
  );
  writeRouteTypes(root, scanRoutes("src/routes", { root }), { routesDir: "src/routes", generatedDir: ".gosolid" });
  return root;
}

/** What tsc prints for the app, empty when it type-checks. */
function tsc(root: string): string {
  try {
    execFileSync(tscBin, ["-p", "tsconfig.json"], { cwd: root, encoding: "utf8", stdio: "pipe" });
    return "";
  } catch (error) {
    const stdout = typeof error === "object" && error !== null && "stdout" in error ? error.stdout : "";
    return (typeof stdout === "string" ? stdout.trim() : "") || String(error);
  }
}

const equal = `
export type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
export const check = <T extends true>(): T | void => {};
`;
const plainPage = `export default function Page() { return <p />; }\n`;

const contractApp: Files = {
  "src/equal.ts": equal,
  "src/projects.ts": `
export interface ProjectSummary { readonly id: string; readonly name: string }
export interface ProjectReference { readonly id: string }
`,
  // An app's own interaction API. The framework only gives it the contract.
  "src/peek.ts": `
import type { HrefArgs, RouteContract, RouteId } from "@lunarhue/gosolid";
export type InputOf<C> = "input" extends keyof C ? {} extends Pick<C, "input"> ? { readonly input?: C["input"] } : { readonly input: C["input"] } : { readonly input?: never };
export type ResultOf<C> = C extends unknown ? "result" extends keyof C ? C["result"] : undefined : never;
type Args<R extends RouteId> = {} extends InputOf<RouteContract<R>>
  ? HrefArgs<R, InputOf<RouteContract<R>>>
  : [options: NonNullable<HrefArgs<R, InputOf<RouteContract<R>>>[0]>];
export type Outcome<T> = { readonly status: "completed"; readonly value: T } | { readonly status: "dismissed" };
export declare const peek: { open<const R extends RouteId>(route: R, ...args: Args<R>): Promise<Outcome<ResultOf<RouteContract<R>>>> };
export declare function usePeekInteraction<C>(): { readonly input: InputOf<C>["input"]; complete(value: ResultOf<C>): void };
`,
  "src/routes/layout.tsx": `
import type { LayoutProps } from "./$types";
// Contracts belong to pages, so no route inherits this one.
export type RouteContract = { result: "layout" };
export default function Layout(props: LayoutProps) { return props.children; }
`,
  "src/routes/page.tsx": plainPage,
  "src/routes/projects/new/page.tsx": `
import type { RouteContract as ContractOf } from "@lunarhue/gosolid";
import { check, type Equal } from "../../../equal";
import { peek, usePeekInteraction } from "../../../peek";
import type { ProjectReference } from "../../../projects";
import type { PageProps, RouteId } from "./$types";
export type RouteContract = { result: ProjectReference };
check<Equal<RouteId, "/projects/new">>();
check<Equal<ContractOf<RouteId>, RouteContract>>();
check<Equal<keyof PageProps, "params" | "search" | "data" | "context">>();
export default function NewProject() {
  const interaction = usePeekInteraction<RouteContract>();
  // A page may open its own route.
  const again = () => peek.open("/projects/new");
  void again;
  // @ts-expect-error the result is a ProjectReference
  interaction.complete({ name: "x" });
  return <button onClick={() => interaction.complete({ id: "p1" })} />;
}
`,
  "src/routes/projects/[projectId]/edit/page.tsx": `
import * as v from "valibot";
import { defineRoute } from "@lunarhue/gosolid";
import type { ProjectReference, ProjectSummary } from "../../../../projects";
export type RouteContract = { input?: { initialData?: ProjectSummary }; result: ProjectReference; readonly audit: ["edit", 1] };
export const route = defineRoute({ search: v.object({ tab: v.optional(v.picklist(["general", "access"]), "general") }) });
export default function EditProject() { return <p />; }
`,
  "src/routes/pick/[kind]/page.tsx": `
export interface RouteContract { input: { max: number }; result: readonly string[] }
export default function Pick() { return <p />; }
`,
  "src/routes/compose/page.tsx": `
interface Draft { input: { body: string } }
export type { Draft as RouteContract };
export default function Compose() { return <p />; }
`,
  "src/contracts.ts": `export type RouteContract = { result: "shared" };\n`,
  "src/routes/shared/page.tsx": `export * from "../../contracts";\n${plainPage}`,
  "src/routes/terminal/[id]/page.client.tsx": `
export type RouteContract = { input: { cwd: string }; result: number };
export default function Terminal() { return <p />; }
`,
  // Neither of these is a type the registry can use.
  "src/routes/value/page.tsx": `export const RouteContract = { result: 1 };\n${plainPage}`,
  "src/routes/private/page.tsx": `type RouteContract = { result: 1 };\nexport const one: RouteContract["result"] = 1;\n${plainPage}`,
  "src/checks.ts": `
import type { HrefOptions, RouteContract, RouteId, RouteParams, RouteRegistry, RouteSearch } from "@lunarhue/gosolid";
import { check, type Equal } from "./equal";
import { peek, type Outcome } from "./peek";
import type { ProjectReference, ProjectSummary } from "./projects";

type Edit = { input?: { initialData?: ProjectSummary }; result: ProjectReference; readonly audit: ["edit", 1] };
check<Equal<RouteContract<"/projects/[projectId]/edit">, Edit>>();
check<Equal<RouteRegistry["/projects/[projectId]/edit"]["contract"], Edit>>();
check<Equal<RouteContract<"/compose">, { input: { body: string } }>>();
check<Equal<RouteContract<"/shared">, { result: "shared" }>>();
check<Equal<RouteContract<"/terminal/[id]">, { input: { cwd: string }; result: number }>>();
check<Equal<RouteContract<"/">, undefined>>();
check<Equal<RouteContract<"/value">, undefined>>();
check<Equal<RouteContract<"/private">, undefined>>();
// @ts-expect-error a page without a contract has no result
export type Phantom = RouteContract<"/">["result"];
// @ts-expect-error no such route
export type Nope = RouteContract<"/nope">;
// @ts-expect-error the edit contract isn't any
check<Equal<RouteContract<"/projects/[projectId]/edit">, any>>();

// Params and search are what they were.
check<Equal<RouteParams<"/projects/[projectId]/edit">, { projectId: string }>>();
check<Equal<RouteSearch<"/projects/[projectId]/edit">, { tab: "general" | "access" }>>();
check<Equal<RouteParams<"/">, Record<string, never>>>();
check<Equal<keyof HrefOptions<"/pick/[kind]">, "params" | "search" | "hash">>();
export const ids: RouteId[] = ["/", "/projects/new"];

const summary: ProjectSummary = { id: "p1", name: "One" };
export async function flows() {
  const target = Math.random() < 0.5 ? "/" : "/projects/new";
  const maybeCreated = await peek.open(target);
  check<Equal<typeof maybeCreated, Outcome<ProjectReference | undefined>>>();
  const created = await peek.open("/projects/new");
  check<Equal<typeof created, Outcome<ProjectReference>>>();
  void peek.open("/projects/[projectId]/edit", { params: { projectId: "p1" } });
  void peek.open("/projects/[projectId]/edit", { params: { projectId: "p1" }, search: { tab: "access" }, input: { initialData: summary } });
  // @ts-expect-error projectId is required
  void peek.open("/projects/[projectId]/edit");
  // @ts-expect-error projectId is required beside the input too
  void peek.open("/projects/[projectId]/edit", { input: { initialData: summary } });
  // @ts-expect-error a summary has a name
  void peek.open("/projects/[projectId]/edit", { params: { projectId: "p1" }, input: { initialData: { id: "p1" } } });
  // @ts-expect-error not a tab
  void peek.open("/projects/[projectId]/edit", { params: { projectId: "p1" }, search: { tab: "nope" } });
  void peek.open("/pick/[kind]", { params: { kind: "user" }, input: { max: 2 } });
  // @ts-expect-error the input is required
  void peek.open("/pick/[kind]", { params: { kind: "user" } });
  void peek.open("/compose", { input: { body: "hi" } });
  // @ts-expect-error the input is required, though the route has no params
  void peek.open("/compose");
  void peek.open("/terminal/[id]", { params: { id: "t1" }, input: { cwd: "/" } });
  const home = await peek.open("/");
  check<Equal<typeof home, Outcome<undefined>>>();
  // @ts-expect-error the home page takes no input
  void peek.open("/", { input: { max: 1 } });
  // @ts-expect-error a contract with only a result takes no input
  void peek.open("/projects/new", { input: {} });
}
`,
};

describe("RouteContract", () => {
  it("gives an app the contract each page exports, and nothing for a page without one", () => {
    expect(tsc(createApp(contractApp))).toBe("");
  }, 60_000);

  it("follows a contract added or removed without running typegen again", () => {
    const uses = `import type { RouteContract } from "@lunarhue/gosolid";\nexport const result: RouteContract<"/">["result"] = 1;\n`;
    const root = createApp({ "src/routes/page.tsx": plainPage, "src/uses.ts": uses });
    expect(tsc(root)).toContain("Property 'result' does not exist on type 'undefined'");
    write(root, { "src/routes/page.tsx": `export type RouteContract = { result: number };\n${plainPage}` });
    expect(tsc(root)).toBe("");
  }, 60_000);

  it("still reports a page that is gone from disk", () => {
    const root = createApp({ "src/routes/page.tsx": plainPage });
    rmSync(join(root, "src/routes/page.tsx"));
    expect(tsc(root)).toContain("src/routes/page");
  }, 60_000);
});

const presentationTypes = `
declare module "@lunarhue/gosolid" {
  interface ServerMiddleware { auth: { rule: { session: "required" | "optional" }; context: { viewer: { email: string } } } }
  interface AppMeta {
    presentation?: "drawer" | "dialog" | false;
    frame?: { title: string; sizes?: readonly number[]; note?: null };
    level?: number;
  }
}
export {};
`;

// Every module's own meta, by file under src/routes. undefined exports no `route`.
const metas: Readonly<Record<string, Readonly<Record<string, JsonValue>> | undefined>> = {
  "layout.tsx": { level: 1, frame: { title: "App", sizes: [1, 2] } },
  "page.tsx": undefined,
  "settings/layout.tsx": { presentation: "drawer", auth: { session: "optional" } },
  "settings/page.tsx": undefined,
  "settings/profile/page.tsx": { presentation: "dialog", frame: { title: "Profile" } },
  "settings/billing/page.tsx": { presentation: false, level: 0 },
  "settings/(security)/layout.tsx": {},
  "settings/(security)/tokens/[id]/layout.tsx": { auth: { session: "required" }, frame: { title: "Token", note: null } },
  "settings/(security)/tokens/[id]/page.tsx": { level: 3 },
  // Go and the router never see this page's meta.
  "settings/terminal/page.client.tsx": { presentation: "dialog" },
  "plain/[...path]/page.tsx": undefined,
};

const metaModule = (file: string): string => {
  const meta = metas[file];
  const route = meta === undefined ? "" : `import { defineRoute } from "@lunarhue/gosolid";\nexport const route = defineRoute({ meta: ${JSON.stringify(meta)} });\n`;
  return route + (file.endsWith("layout.tsx") ? `export default function Layout() { return <main />; }\n` : plainPage);
};

/** A JSON value as the readonly literal type `defineRoute` infers for it. */
const literalType = (value: JsonValue): string => {
  if (Array.isArray(value)) return `readonly [${value.map(literalType).join(", ")}]`;
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  return `{ ${Object.entries(value).map(([key, item]) => `readonly ${JSON.stringify(key)}: ${literalType(item)}`).join("; ")} }`;
};

const metaApp: Files = {
  "src/equal.ts": equal,
  "src/registries.ts": presentationTypes,
  ...Object.fromEntries(Object.keys(metas).map((file) => [`src/routes/${file}`, metaModule(file)])),
  // A page may use the app's typed navigation on its own route, and lazily.
  "src/routes/settings/page.tsx": `
import { useNavigate } from "@lunarhue/gosolid/router";
import { opener } from "../../present";
export const lazy = () => import("./profile/page");
export default function Settings() {
  const open = opener(useNavigate());
  return <button onClick={() => void open("/settings", "drawer")} />;
}
`,
  "src/present.tsx": `
import type { HrefArgs, RouteId, RouteMeta } from "@lunarhue/gosolid";
import { Link, type LinkProps, type Navigate } from "@lunarhue/gosolid/router";
/** Routes whose effective meta opts in. */
export type Presentable = { [R in RouteId]: RouteMeta<R> extends { readonly presentation: "drawer" | "dialog" } ? R : never }[RouteId];
type PresentationOf<R extends RouteId> = RouteMeta<R> extends { readonly presentation: infer P } ? P : never;
export const opener = (navigate: Navigate) =>
  <const R extends Presentable>(route: R, as: PresentationOf<R>, ...args: HrefArgs<R>): Promise<unknown> => {
    void [navigate, route, as, args];
    return Promise.resolve();
  };
export function PresentLink<const R extends Presentable>(props: LinkProps<R> & { readonly as: PresentationOf<R> }) {
  return <Link {...(props as LinkProps<R>)} />;
}
`,
  "src/checks.tsx": `
import { defineRoute, type InferMeta, type RouteDefinition, type RouteMeta, type RouteParams, type RouteRegistry } from "@lunarhue/gosolid";
import type { Navigate } from "@lunarhue/gosolid/router";
import { check, type Equal } from "./equal";
import { opener, PresentLink, type Presentable } from "./present";
import type * as Billing from "./routes/settings/billing/page";
import type * as Settings from "./routes/settings/page";

check<Equal<Presentable, "/settings" | "/settings/profile" | "/settings/tokens/[id]" | "/settings/terminal">>();
check<Equal<RouteRegistry["/settings/billing"]["meta"], RouteMeta<"/settings/billing">>>();
check<Equal<RouteParams<"/settings/tokens/[id]">, { id: string }>>();
// The page's own declaration, apart from what it inherits.
check<Equal<InferMeta<[typeof Billing]>, { readonly presentation: false; readonly level: 0 }>>();
check<Equal<keyof InferMeta<[typeof Settings]>, never>>();
// @ts-expect-error no module on this route sets presentation
export type Absent = RouteMeta<"/">["presentation"];
// @ts-expect-error a literal, not the declared union
check<Equal<RouteMeta<"/settings">["presentation"], "drawer" | "dialog" | false>>();
// @ts-expect-error no such route
export type Nope = RouteMeta<"/nope">;

// A key an inner module may leave out can still have the outer value.
declare const some: boolean;
declare const loose: RouteDefinition<{ readonly level?: 2; readonly presentation?: "dialog" }>;
const outer = { route: defineRoute({ meta: { level: 1 } }) };
type Loose = InferMeta<[typeof outer, { route: typeof loose }]>;
check<Equal<Loose, { readonly level: 1 | 2; readonly presentation?: "dialog" }>>();
const either = { route: defineRoute({ meta: some ? { presentation: "drawer" } : { presentation: false } }) };
check<Equal<InferMeta<[typeof outer, typeof either]>["presentation"], "drawer" | false>>();
check<Equal<InferMeta<[typeof outer, typeof either]>["level"], 1>>();

declare const navigate: Navigate;
const open = opener(navigate);
void open("/settings", "drawer");
void open("/settings/profile", "dialog");
void open("/settings/tokens/[id]", "drawer", { params: { id: "t1" }, hash: "top" });
// @ts-expect-error the profile page replaced the layout's drawer
void open("/settings/profile", "drawer");
// @ts-expect-error billing opted out
void open("/settings/billing", "drawer");
// @ts-expect-error nothing opted the home page in
void open("/", "drawer");
// @ts-expect-error the id is still required
void open("/settings/tokens/[id]", "drawer");
export const links = () => [
  <PresentLink to="/settings/profile" as="dialog">Profile</PresentLink>,
  <PresentLink to="/settings/tokens/[id]" params={{ id: "t1" }} as="drawer">Token</PresentLink>,
  // @ts-expect-error the id is still required
  <PresentLink to="/settings/tokens/[id]" as="drawer">Token</PresentLink>,
  // @ts-expect-error not this page's presentation
  <PresentLink to="/settings/profile" as="drawer">Profile</PresentLink>,
];
`,
};

describe("RouteMeta", () => {
  it("has the meta routes.json has, as literals, and types an app's own navigation", () => {
    const root = createApp(metaApp);
    const manifest = buildRouteManifest(scanRoutes("src/routes", { root }), (module) => {
      const meta = metas[module.slice("src/routes/".length)];
      return meta === undefined ? {} : { route: { meta } };
    });
    expect(manifest.routes).toHaveLength(7);
    expect(manifest.routes.find((route) => route.id === "/settings/tokens/[id]")?.meta).toEqual({
      level: 3,
      frame: { title: "Token", note: null },
      presentation: "drawer",
      auth: { session: "required" },
    });
    const lines = manifest.routes.map(({ id, meta }) => `check<Equal<RouteMeta<${JSON.stringify(id)}>, ${literalType(meta)}>>();\n`);
    write(root, { "src/runtime.ts": `import type { RouteMeta } from "@lunarhue/gosolid";\nimport { check, type Equal } from "./equal";\n${lines.join("")}` });
    expect(tsc(root)).toBe("");
  }, 60_000);
});

const diagnosticsApp: Files = {
  "src/routes/page.tsx": plainPage,
  "src/routes/docs/[[...slug]]/page.tsx": plainPage,
  // The loader reads q, but the route declares no search schema.
  "src/routes/data/page.tsx": `
import { cap, defineRoute, query } from "@lunarhue/gosolid";
export const route = defineRoute({ data: { site: cap("site.info"), items: cap("item.list", { q: query("q") }) } });
${plainPage}`,
  "src/routes/items/page.tsx": `
import { defineRoute } from "@lunarhue/gosolid";
import * as v from "valibot";
export const route = defineRoute({ search: v.object({ q: v.optional(v.string()) }) });
${plainPage}`,
  "src/registries.ts": `
import "@lunarhue/gosolid";
declare module "@lunarhue/gosolid" {
  interface ServerCapabilities {
    "site.info": { input: Record<string, never>; output: string };
    "item.list": { input: { q: string }; output: string[] };
  }
}
`,
  "src/valid.tsx": `
import { href } from "@lunarhue/gosolid";
import { Link, type Navigate } from "@lunarhue/gosolid/router";
declare const navigate: Navigate;
href("/data", { search: {} });
href("/data", { search: { q: undefined } });
href("/items", { search: { q: "x" } });
href("/docs/[[...slug]]");
void navigate("/data", { search: {} });
void navigate("/data", { search: { q: undefined } });
void navigate("/data", { search: (prev) => prev });
void navigate("/items", { search: (prev) => ({ ...prev, q: "x" }) });
void navigate(".", { search: { q: "x" } });
void navigate("/docs/[[...slug]]", { params: { slug: "a/b" } });
export const links = () => [
  <Link to="/data" search={{}}>Data</Link>,
  <Link to="/data" search={{ q: undefined }}>Data</Link>,
  <Link to="/data" search={(prev) => prev}>Data</Link>,
  <Link to="/items" search={{ q: "x" }}>Items</Link>,
  <Link to="." search={{ q: "x" }}>Here</Link>,
  <Link to="/docs/[[...slug]]">Docs</Link>,
];
`,
};

describe("link and cap errors", () => {
  it("accept every call that needs no schema or input", () => {
    expect(tsc(createApp(diagnosticsApp))).toBe("");
  }, 60_000);

  it.each([
    ["href()", `href("/data", { search: { q: "x" } });`],
    ["navigate()", `void navigate("/data", { search: { q: "x" } });`],
    ["a navigate() updater", `void navigate("/data", { search: (prev) => ({ ...prev, q: "x" }) });`],
    ["<Link>", `export const link = () => <Link to="/data" search={{ q: "x" }}>Data</Link>;`],
    ["a <Link> updater", `export const link = () => <Link to="/data" search={(prev) => ({ ...prev, q: "x" })}>Data</Link>;`],
  ])("name the missing search schema for %s", (_name, call) => {
    const root = createApp({
      ...diagnosticsApp,
      "src/invalid.tsx": `import { href } from "@lunarhue/gosolid";
import { Link, type Navigate } from "@lunarhue/gosolid/router";
declare const navigate: Navigate;
export const used = [href, Link, navigate];
${call}
`,
    });
    const output = tsc(root);
    expect(output.match(/error TS/g)).toHaveLength(1);
    expect(output).toContain("Type 'string' is not assignable to type 'RouteHasNoSearchSchema'");
  }, 60_000);

  it("name the argument for a cap() call that leaves out a required input", () => {
    const root = createApp({
      ...diagnosticsApp,
      "src/invalid.ts": `import { cap } from "@lunarhue/gosolid";
cap("item.list");
cap("item.list", {});
`,
    });
    const output = tsc(root);
    expect(output.match(/error TS/g)).toHaveLength(2);
    expect(output).toContain(`Argument of type '"item.list"' is not assignable to parameter of type '"item.list" & CapabilityNeedsInput'`);
    expect(output).toContain("Property 'q' is missing");
    expect(output).not.toContain("No overload matches");
  }, 60_000);
});
