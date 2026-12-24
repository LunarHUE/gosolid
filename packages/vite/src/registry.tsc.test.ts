// Runs the generated RouteRegistry through the real tsc in small apps with
// typed wrappers of their own. The apps mark what must fail with @ts-expect-error.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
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
export type ResultOf<C> = "result" extends keyof C ? C["result"] : undefined;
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
