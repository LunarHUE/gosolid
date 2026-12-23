// Runs tsc over an app that imports *.client.tsx components, with the
// declarations writeClientTypes wrote and the real Solid and router types.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, expect, it } from "vitest";
import { writeClientTypes } from "./client-types.js";

const packageDir = fileURLToPath(new URL("..", import.meta.url));
const tsc = join(packageDir, "..", "..", "node_modules", ".bin", "tsc");

const app: Readonly<Record<string, string>> = {
  "src/ui/Chart.client.tsx": `
export interface ChartProps { readonly series: readonly number[]; readonly title?: string }
export const helper = 1;
export default function Chart(props: ChartProps) {
  return <p>{props.series.length}</p>;
}
`,
  "src/ui/Clock.client.tsx": `
function Clock() { return <time />; }
export { Clock as default };
`,
  "src/ui/List.client.tsx": `
import type { JSX } from "@solidjs/web";
export interface ListProps<T> { readonly items: readonly T[]; readonly row: (item: T) => JSX.Element }
export default function List<T>(props: ListProps<T>) { return <p>{props.items.map(props.row)}</p>; }
`,
  // A browser-only module gets the same types, which eagerClientComponent() makes true.
  "src/ui/Panel.client.tsx": `
import Chart, { helper } from "./Chart.client";
import DirectChart from "./Chart.client.tsx";
import DirectList from "./List.client.tsx";
export const ready: Promise<void> = Chart.preload();
export const bad = () => [
  // @ts-expect-error series is required
  <Chart fallback="loading" />,
  // @ts-expect-error with the extension, the import is the component itself
  <DirectChart series={[1]} fallback="loading" />,
];
// @ts-expect-error and has no preload
void DirectChart.preload;
export default function Panel() {
  return (
    <>
      <Chart series={[helper]} fallback={<b>never shown</b>} />
      <DirectList items={[{ name: "a" }]} row={(item) => <b>{item.name.toUpperCase()}</b>} />
    </>
  );
}
`,
  "src/entry-client.tsx": `
import Panel from "./ui/Panel.client";
void Panel.preload();
export const view = () => <Panel fallback="never shown" />;
`,
  "src/ui/named.client.tsx": `export const Named = () => <p />;\n`,
  "src/page.tsx": `
import { clientOnly } from "@lunarhue/gosolid";
import Aliased from "~/ui/Chart.client";
import Chart, { type ChartProps } from "./ui/Chart.client";
import type ChartType from "./ui/Chart.client";
import Clock from "./ui/Clock.client";
import List from "./ui/List.client";
import DirectList from "./ui/List.client.tsx";
// @ts-expect-error the module has no default export
import Missing from "./ui/named.client";

const Explicit = clientOnly(() => import("./ui/Chart.client"));
const props: ChartProps = { series: [1] };
export type Kind = typeof ChartType;
export const preloads: Promise<void>[] = [Chart.preload(), Aliased.preload(), Clock.preload()];
export const good = () => [
  <Chart {...props} fallback={<b>loading</b>} />,
  <Chart series={[1]} title="t" />,
  <Aliased series={[1]} fallback="loading" />,
  <Explicit series={[1]} fallback="loading" />,
  <Clock />,
  // With the extension, a generic component keeps its type parameter.
  <DirectList items={[{ name: "a" }]} row={(item) => <b>{item.name.toUpperCase()}</b>} />,
];
export const bad = () => [
  // @ts-expect-error series is required, with or without a fallback
  <Chart fallback="loading" />,
  // @ts-expect-error series holds numbers
  <Chart series={["1"]} />,
  // @ts-expect-error no such prop
  <Chart series={[1]} colour="red" />,
  // @ts-expect-error a fallback is something to render
  <Chart series={[1]} fallback={() => new Map()} />,
  // @ts-expect-error without it, the type parameter is unknown
  <List items={[{ name: "a" }]} row={(item) => <b>{item.name}</b>} />,
];
void Missing;
`,
};

const root = mkdtempSync(join(packageDir, ".typegen-tsc-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const text = (value: unknown): string => (typeof value === "string" ? value : "");

it("types fallback and preload on a *.client.tsx import and keeps the component's own props", () => {
  for (const [file, source] of Object.entries(app)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), source);
  }
  writeFileSync(
    join(root, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "es2022",
        lib: ["es2022", "dom", "dom.iterable"],
        module: "preserve",
        moduleResolution: "bundler",
        strict: true,
        skipLibCheck: false,
        noEmit: true,
        allowImportingTsExtensions: true,
        types: [],
        jsx: "preserve",
        jsxImportSource: "@solidjs/web",
        allowArbitraryExtensions: true,
        customConditions: ["@lunarhue/source"],
        paths: { "~/*": ["./src/*"] },
      },
      include: ["src"],
    }),
  );
  writeClientTypes(root, { routesDir: "src/routes", outDir: "dist", enabled: true });
  let output = "";
  try {
    execFileSync(tsc, ["-p", "tsconfig.json"], { cwd: root, encoding: "utf8", stdio: "pipe" });
  } catch (error) {
    output = (typeof error === "object" && error !== null && "stdout" in error ? text(error.stdout) : "") || "tsc failed";
  }
  expect(output).toBe("");
}, 60_000);
