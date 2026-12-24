// Checks that a consumer can emit and type-check declarations for its own code
// with skipLibCheck off. Each consumer gets a strict, pnpm-style install: our
// packages are copied into node_modules/.pnpm, and a package sees only its own
// peers. So a declaration that names a type from a package the consumer
// didn't install fails here, as it would for a real app.
//
// Build first:
//   bun run build && bun run check:consumer-types
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tsc = join(root, "node_modules", ".bin", "tsc");

type Package = "router" | "vite";

interface Consumer {
  readonly name: string;
  readonly source: string;
  /** Our packages the consumer depends on. Their peers are installed with them. */
  readonly installs: readonly Package[];
  /** Other packages the app installs itself, found where the workspace installed them for `installs[0]`. */
  readonly deps?: readonly string[];
}

const routerConsumer = `
import type { JSX } from "@solidjs/web";
import * as v from "valibot";
import {
  cap,
  ClientOnly,
  clientOnly,
  createHydrated,
  defineClientCapability,
  defineRoute,
  href,
  param,
  query,
  type DataRead,
  type DataStreamFrame,
  type InferContext,
  type InferData,
  type InferSearch,
  type RouteManifest,
} from "@lunarhue/gosolid";
import { hydrateApp } from "@lunarhue/gosolid/client";
import { createDataClient, DataStreamError, withChunkSkewFallback } from "@lunarhue/gosolid/data";
import {
  createMemoryHistory,
  createQueryViewHistory,
  createSharedDataCache,
  isLinkActive,
  Link,
  RouterProvider,
  RouterView,
  useBeforeLeave,
  useLocation,
  useNavigate,
  useNavigation,
  useParams,
  usePreload,
  useRevalidator,
  useRouteMatches,
  useRouteMeta,
  useView,
  useViewStatus,
  Head as RouterHeadPart,
  Scripts as RouterScriptsPart,
  type DocumentProps as RouterDocumentProps,
  matchRoutes,
  preloadRoutes,
  type ClientRoute,
  type PreloadMode,
  type QueryViewHistory,
  type HeadDescriptor,
  type RouteMatchEntry,
  type ViewStatusProps,
} from "@lunarhue/gosolid/router";
import { createServerEntry, Head, Scripts, type ClientAssets, type DocumentProps, type RenderRequest } from "@lunarhue/gosolid/server";

export interface Machine {
  readonly id: string;
  readonly hostname: string;
}

declare module "@lunarhue/gosolid" {
  interface ServerCapabilities {
    "machine.get": { input: { id: string }; output: Machine };
  }
  interface ServerMiddleware {
    auth: { rule: { session: "required" | "optional" }; context: { viewer: { email: string } } };
  }
  interface AppMeta {
    peek?: { surface: "peek" | "page" };
    frame?: { title: string; description?: string; width?: "sm" | "md" | "lg" };
  }
  interface RouteRegistry {
    "/machines/[id]": { params: { id: string }; search: { tab: "overview" | "logs" } };
  }
}

export const route = defineRoute({
  meta: { auth: { session: "required" }, peek: { surface: "peek" } },
  search: v.object({ tab: v.optional(v.picklist(["overview", "logs"]), "overview") }),
  data: { summary: cap("machine.get", { id: param("id") }), byTab: cap("machine.get", { id: query("tab") }) },
  head: ({ data, search, context }) => ({
    title: \`\${data.summary.data()?.hostname ?? "Machine"} \${search().tab} \${context.auth.viewer.email}\`,
    meta: [{ name: "description", content: "A machine" }, { property: "og:type", content: "website" }],
  }),
});

export interface HostRead {
  readonly host: () => string | undefined;
}
export const adapted = defineRoute({
  data: { summary: cap("machine.get", { id: param("id") }, (read): HostRead => ({ host: () => read.data()?.hostname })) },
  head: ({ data }) => ({ title: data.summary.host() ?? "Machine" }),
});
export const host = (data: InferData<{ route: typeof adapted }>): string | undefined => data.summary.host();
export type PageData = InferData<{ route: typeof route }>;
export type PageSearch = InferSearch<{ route: typeof route }>;
export const hostname = (read: DataRead<Machine>) => read.data()?.hostname;
export const done: DataStreamFrame = { type: "done" };
export const manifest: RouteManifest = { version: 1, routes: [] };
export const client = createDataClient({ buildId: "b1", fetch: globalThis.fetch });
export const summary = client.createDataRead<Machine>("summary");
export const isStreamError = (error: unknown) => error instanceof DataStreamError;
export const page = () => withChunkSkewFallback(() => import("./index.js"), "/machines/m1");
export type PageContext = InferContext<[{ route: typeof route }]>;
export const url = href("/machines/[id]", { params: { id: "m1" }, search: { tab: "logs" } });
export const Widget = (props: { readonly label: string }): JSX.Element => props.label;
export const LazyWidget = clientOnly(() => Promise.resolve({ default: Widget }));
export const widget = (): JSX.Element => LazyWidget({ label: "w", fallback: "loading" });
export const boundary = (): JSX.Element => ClientOnly({ fallback: "loading", children: "live" });
export const isHydrated = (): (() => boolean) => createHydrated();
export const removeHooks = defineClientCapability("machine.get", { hydrate: (input, machine) => void [input.id, machine.hostname] });
export const routes: ClientRoute[] = [{ id: "/machines/[id]", path: "/machines/{id}", page: () => Promise.resolve({ default: () => null }) }];
export const cache = createSharedDataCache({ ttl: 5_000 });
export const app = (): JSX.Element =>
  RouterProvider({
    routes,
    cache,
    defaultPreload: "intent",
    defaultPreloadDelay: 80,
    children: [
      RouterView({ history: createMemoryHistory(["/machines/m1"]) }),
      Link({ to: "/machines/[id]", params: { id: "m1" }, preload: "intent" }),
      Link({ to: "/machines/[id]", params: { id: "m2" }, preload: "viewport", preloadDelay: 0 }),
    ],
  });
export const chunksOnly: PreloadMode = "chunks";
export const useWarm = () => {
  const preload = usePreload();
  return () => preload("/machines/[id]", { params: { id: "m2" }, mode: chunksOnly === "chunks" ? "chunks" : "all" });
};
export const nav = () =>
  Link({ to: "/machines/[id]", params: { id: "m1" }, activeClass: "on", inactiveClass: "off", activeOptions: { exact: true, includeSearch: true } });
export const useViewState = () => {
  const location = useLocation();
  const params = useParams<{ id: string }>();
  const navigation = useNavigation();
  const { revalidate, state } = useRevalidator();
  return { location, params, navigation, revalidate, state, active: isLinkActive("/machines", location()) };
};
export const matched = matchRoutes(routes, "/machines/m1")?.params;
export const loaded = () => preloadRoutes(routes, "/machines/m1");
export const assets: ClientAssets = { entry: "/_client/assets/entry.js", scripts: [], css: [], modulepreload: [], routes: {} };
export const Status = (props: ViewStatusProps): JSX.Element => \`\${props.status} at \${props.pathname}\`;
export const Document = (props: DocumentProps): JSX.Element => [Head(), props.children, Scripts()];
export const RouterHead = (props: RouterDocumentProps): JSX.Element => [RouterHeadPart(), props.children, RouterScriptsPart()];
export const appHead: HeadDescriptor = { titleTemplate: "%s | Acme" };
export const render = createServerEntry({ routes, assets, layout: { Document }, head: appHead });
export const renderDocument = createServerEntry({ routes, assets, layout: {}, unsafeHydrateDocument: true });
export const request: RenderRequest = { url: "/", buildId: "b1", views: [{ name: "page", path: "/" }] };
export const hydrated = () => hydrateApp({ routes, head: appHead });
export const hydratedDocument = () => hydrateApp({ routes, unsafeHydrateDocument: true });
export const statusView = () => RouterView({ name: "drawer", status: Status, skipLayout: true });
export const useStatus = () => useViewStatus();
export const useFrame = () => {
  const meta = useRouteMeta();
  const matches = useRouteMatches();
  const view = useView();
  return {
    title: () => meta().frame?.title ?? "Untitled",
    width: () => meta().frame?.width,
    session: () => meta().auth?.session,
    pageMeta: () => matches().find((match: RouteMatchEntry) => match.kind === "page")?.meta.frame,
    viewMatches: view?.matches,
  };
};
export const head = (): HeadDescriptor => ({ titleTemplate: (title) => (title === undefined ? "Acme" : \`\${title} | Acme\`), links: [{ rel: "canonical", href: "/machines" }] });
export const optOut: HeadDescriptor = { title: "Sign in", titleTemplate: null };
export const withHead = (): JSX.Element => RouterProvider({ routes, head: appHead, children: RouterView({}) });
export const useLeaveGuard = (dirty: () => boolean, ask: () => Promise<boolean>) =>
  useBeforeLeave(
    async (event) => {
      if (dirty() && !(await ask())) event.preventDefault();
    },
    { when: dirty },
  );
export const stopGuarding = createMemoryHistory().beforeLeave((event) => event.preventDefault());
export const useGo = () => {
  const navigate = useNavigate();
  return () => navigate("/machines/[id]", { params: { id: "m2" }, replace: true });
};
export const drawer: QueryViewHistory = createQueryViewHistory(createMemoryHistory(["/?p=/machines/m1"]), "p");
export const drawerPath: string | undefined = drawer.path();
export const closeDrawer = (): Promise<boolean> => drawer.close({ replace: true });
export const withDrawer = (): JSX.Element =>
  RouterProvider({
    routes,
    children: [RouterView({ name: "secondary", history: drawer, skipLayout: true }), Link({ to: "/machines/[id]", params: { id: "m2" }, view: "secondary" })],
  });
`;

// Shaped like an app's vite.config.ts, which installs vite beside the plugin.
const viteConsumer = `
import { defineConfig } from "vite";
import { resolveOptions, gosolid, type GoSolidPluginOptions } from "@lunarhue/gosolid-vite";

const options: GoSolidPluginOptions = { routesDir: "src/routes" };
export const plugin = gosolid(options);
export const resolved = resolveOptions(options);
export default defineConfig({ plugins: [plugin] });
`;

// Shaped like a custom entry-client / entry-server referencing @lunarhue/gosolid-vite/client.
const virtualTypesConsumer = `
/// <reference types="@lunarhue/gosolid-vite/client" />
import { hydrateApp } from "@lunarhue/gosolid/client";
import { createServerEntry } from "@lunarhue/gosolid/server";
import assets from "virtual:gosolid/assets";
import { routes } from "virtual:gosolid/routes";

export const server = createServerEntry({ routes, assets });
export const client = () => hydrateApp({ routes });
`;

const consumers: readonly Consumer[] = [
  // valibot is the app's own dependency, not a peer: the router reads search
  // schemas through Standard Schema, so its declarations must not need it.
  { name: "router", source: routerConsumer, installs: ["router"], deps: ["valibot"] },
  { name: "vite", source: viteConsumer, installs: ["vite"] },
  { name: "vite-client-types", source: virtualTypesConsumer, installs: ["router", "vite"] },
];

// An app that imports a *.client.tsx component and reads its RouteRegistry.
// `gosolid-vite types` writes its declarations, then tsc checks the app and those declarations.
const clientComponentApp: Readonly<Record<string, string>> = {
  "src/checks.ts": `
import type { RouteContract, RouteMeta } from "@lunarhue/gosolid";
declare module "@lunarhue/gosolid" {
  interface AppMeta { surface?: "peek" | "page" | false }
}
export const surface: RouteMeta<"/pick/[kind]"> = { surface: "peek" };
// @ts-expect-error the page set another surface
export const wrong: RouteMeta<"/pick/[kind]"> = { surface: "page" };
export const picked: RouteContract<"/pick/[kind]"> = { result: "a" };
// @ts-expect-error the result is a string
export const bad: RouteContract<"/pick/[kind]"> = { result: 1 };
export const none: RouteContract<"/"> = undefined;
// @ts-expect-error the home page has no contract
export const phantom: RouteContract<"/"> = { result: "a" };
`,
  "src/routes/pick/[kind]/page.tsx": `
import { defineRoute } from "@lunarhue/gosolid";
import type { RouteId } from "./$types";
export const route = defineRoute({ meta: { surface: "peek" } });
export type RouteContract = { result: string };
export const id: RouteId = "/pick/[kind]";
export default function Pick() { return <p />; }
`,
  "src/routes/page.tsx": `
import Chart, { type ChartProps } from "../Chart.client";
const props: ChartProps = { series: [1] };
export default function Page() {
  void Chart.preload();
  return [
    <Chart {...props} fallback={<p>loading</p>} />,
    <Chart series={[1]} />,
    // @ts-expect-error series is required
    <Chart fallback="loading" />,
  ];
}
`,
  "src/Chart.client.tsx": `
export interface ChartProps { readonly series: readonly number[] }
export default function Chart(props: ChartProps) { return <p>{props.series.length}</p>; }
`,
};

const packageName: Readonly<Record<Package, string>> = { router: "@lunarhue/gosolid", vite: "@lunarhue/gosolid-vite" };
const peers: Readonly<Record<Package, readonly string[]>> = {
  router: ["solid-js", "@solidjs/web"],
  vite: ["vite"],
};

const compilerOptions = {
  target: "es2022",
  lib: ["es2022", "dom"],
  module: "preserve",
  moduleResolution: "bundler",
  strict: true,
  skipLibCheck: false,
  types: [],
};

function link(nodeModules: string, name: string, target: string): void {
  const path = join(nodeModules, name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path, "dir");
}

/** Where the workspace installed `peer` for `pkg`: the package's own node_modules, or the root's. */
function peerPath(pkg: Package, peer: string): string {
  const own = join(root, "packages", pkg, "node_modules", peer);
  const hoisted = join(root, "node_modules", peer);
  if (existsSync(own)) return own;
  if (existsSync(hoisted)) return hoisted;
  throw new Error(`${peer} isn't installed for ${packageName[pkg]}. Run bun install.`);
}

// Lays out node_modules/.pnpm/<pkg>/node_modules with a copy of the package
// beside links to its peers, then links the installed packages and their
// peers into the consumer's node_modules.
function install(dir: string, installs: readonly Package[], deps: readonly string[]): void {
  const nodeModules = join(dir, "node_modules");
  const store = (pkg: Package) => join(nodeModules, ".pnpm", pkg, "node_modules");
  for (const pkg of installs) {
    cpSync(join(root, "packages", pkg), join(store(pkg), packageName[pkg]), {
      recursive: true,
      filter: (source) => !/[\\/](node_modules|src)$/.test(source),
    });
    for (const peer of peers[pkg]) link(store(pkg), peer, peerPath(pkg, peer));
    link(nodeModules, packageName[pkg], join(store(pkg), packageName[pkg]));
    for (const peer of peers[pkg]) link(nodeModules, peer, peerPath(pkg, peer));
  }
  const [first] = installs;
  if (first !== undefined) for (const dep of deps) link(nodeModules, dep, peerPath(first, dep));
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function run(cwd: string, project: string): string | undefined {
  try {
    execFileSync(tsc, ["-p", project], { cwd, encoding: "utf8", stdio: "pipe" });
    return undefined;
  } catch (error) {
    const thrown = typeof error === "object" && error !== null ? error : {};
    const stdout = "stdout" in thrown ? text(thrown.stdout) : "";
    const stderr = "stderr" in thrown ? text(thrown.stderr) : "";
    return `${stdout}${stderr}`.trim() || String(error);
  }
}

function checkClientComponents(): string | undefined {
  const dir = mkdtempSync(join(tmpdir(), "gosolid-consumer-"));
  try {
    install(dir, ["router", "vite"], []);
    for (const [file, content] of Object.entries(clientComponentApp)) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), content);
    }
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { ...compilerOptions, noEmit: true, rootDirs: ["src/routes", ".gosolid/types"], jsx: "preserve", jsxImportSource: "@solidjs/web", allowArbitraryExtensions: true },
        include: ["src", ".gosolid/routes.gen.d.ts"],
      }),
    );
    execFileSync("node", [join(dir, "node_modules", packageName.vite, "dist", "cli.js"), "types"], { cwd: dir, stdio: "pipe" });
    return run(dir, "tsconfig.json");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

let failed = false;
const clientComponents = checkClientComponents();
console.log(`client-components: ${clientComponents ?? "ok"}`);
if (clientComponents !== undefined) failed = true;
for (const { name, source, installs, deps = [] } of consumers) {
  const dir = mkdtempSync(join(tmpdir(), "gosolid-consumer-"));
  try {
    install(dir, installs, deps);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
    writeFileSync(join(dir, "index.ts"), source);
    writeFileSync(
      join(dir, "tsconfig.emit.json"),
      JSON.stringify({ compilerOptions: { ...compilerOptions, declaration: true, emitDeclarationOnly: true, outDir: "out" }, files: ["index.ts"] }),
    );
    writeFileSync(
      join(dir, "tsconfig.check.json"),
      JSON.stringify({ compilerOptions: { ...compilerOptions, noEmit: true }, files: ["out/index.d.ts"] }),
    );

    const emitted = run(dir, "tsconfig.emit.json");
    const checked = emitted ?? run(dir, "tsconfig.check.json");
    if (checked === undefined) {
      console.log(`${name}: ok`);
      continue;
    }
    failed = true;
    console.error(`${name}: ${emitted === undefined ? "the emitted declarations don't type-check" : "emit failed"}`);
    console.error(checked);
    if (emitted === undefined) console.error(`\nout/index.d.ts:\n${readFileSync(join(dir, "out", "index.d.ts"), "utf8")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (failed) process.exit(1);
