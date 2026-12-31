// Creates one app for each template, topology and add-on combination that
// changes the output, all at once. It runs each app's own typecheck script
// before anything is generated, then checks the app the way CI checks the
// examples: gosolid gen, vite build, tsc, oxlint, go vet, go build and go
// test. Only the first step, which builds the SDK, may download Go modules, and
// only those the module cache lacks. Each app links its npm dependencies to the
// copies this checkout installed, and go.mod points at its go/ folder, so a
// broken template or add-on fails here before a release.
//
//   bun run build && bun run check:templates [--keep] [name...]
//
// The packages must be built first: the apps import their dist/, as an
// installed app would. Give names from the list below to run only those.
// --keep leaves the apps in place and prints where they are.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createApp, layoutFor, type CreateOptions } from "../src/index.js";
import { linkGosolidVite } from "./link-bin.js";

const pkg = dirname(dirname(fileURLToPath(import.meta.url)));
const repo = dirname(dirname(pkg));
const bin = (tool: string): string => join(repo, "node_modules", ".bin", tool);

/** The apps to check. Package managers only change scripts and docs, which the unit tests cover. */
export const variants: readonly (Omit<CreateOptions, "dir"> & { readonly name: string })[] = [
  { name: "base", template: "base" },
  { name: "base-split", template: "base", topology: "split-api" },
  { name: "base-flat-tailwind", template: "base", srcDir: false, addons: ["tailwind"] },
  { name: "mono", template: "monorepo" },
  { name: "mono-tailwind", template: "monorepo", srcDir: false, addons: ["tailwind"] },
  { name: "mono-split", template: "monorepo", topology: "split-api", srcDir: false },
  { name: "mono-split-tailwind-air", template: "monorepo", topology: "split-api", addons: ["tailwind", "air"] },
];

// Workspace members that installed the packages a new app depends on.
const installed = ["packages/create-gosolid/templates/base", "packages/create-gosolid/templates/monorepo/apps/web", "examples/tailwind", "."].map((dir) => join(repo, dir));

/** Where this checkout installed `name`, with symlinks resolved. */
function installedPackage(name: string): string {
  for (const dir of installed) {
    const path = join(dir, "node_modules", name);
    if (existsSync(path)) return realpathSync(path);
  }
  throw new Error(`no workspace member installed ${name}: run bun install`);
}

interface Manifest {
  readonly name?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

// Every file this reads is a package.json createApp wrote.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const readManifest = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8")) as Manifest;

/**
 * Gives the app a node_modules/ of links: its workspace packages to their
 * folders, and every other dependency to this checkout's installed copy.
 */
function linkModules(root: string, workspaces: readonly string[]): void {
  const local = new Map<string, string>();
  const wanted = new Set<string>();
  for (const dir of workspaces) {
    const manifest = readManifest(join(root, dir, "package.json"));
    if (dir !== "." && manifest.name !== undefined) local.set(manifest.name, join(root, dir));
    for (const dep of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) wanted.add(dep);
  }
  for (const name of [...wanted, ...local.keys()]) {
    const link = join(root, "node_modules", name);
    if (existsSync(link)) continue;
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(local.get(name) ?? installedPackage(name), link, "dir");
  }
  linkGosolidVite(root);
}

interface Step {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Output that fails the step even when it exits 0. */
  readonly reject?: RegExp;
}

interface StepResult {
  readonly step: Step;
  readonly code: number | null;
  readonly output: string;
  readonly ms: number;
}

function runStep(step: Step): Promise<StepResult> {
  const started = performance.now();
  return new Promise((done) => {
    // oxlint finds tsgolint on the PATH, which `bun run` sets up and `bun scripts/...` doesn't.
    const env = { ...process.env, PATH: `${join(repo, "node_modules", ".bin")}${delimiter}${process.env["PATH"] ?? ""}`, ...step.env };
    const child = spawn(step.command, step.args, { cwd: step.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", (error) => done({ step, code: -1, output: `${output}${error.message}\n`, ms: performance.now() - started }));
    child.on("close", (code) => {
      const rejected = code === 0 && step.reject?.test(output) === true;
      done({ step, code: rejected ? 1 : code, output: rejected ? `${output}\noutput matched ${String(step.reject)}\n` : output, ms: performance.now() - started });
    });
  });
}

/** The checks for one app, in order. Each needs the ones before it: tsc reads the route types vite build writes. */
function stepsFor(root: string, variant: (typeof variants)[number], gosolid: string): Step[] {
  const template = variant.template ?? "base";
  const topology = variant.topology ?? "all-in-one";
  const layout = layoutFor(template, variant.srcDir ?? true, topology);
  const app = join(root, layout.appDir);
  const steps: Step[] = [
    // The command the CLI prints, at the version go.mod replaces. It adds go.sum.
    { name: "go get", command: "go", args: ["get", "github.com/lunarhue/gosolid/go@v0.0.0"], cwd: root },
    // The app's own script, on a clean checkout: no .gosolid/ and no build yet.
    { name: "typecheck script", command: "bun", args: ["run", "typecheck"], cwd: app },
    { name: "gosolid gen", command: gosolid, args: ["gen"], cwd: app },
    { name: "vite build", command: bin("vite"), args: ["build", "--logLevel", "warn"], cwd: app },
    { name: "tsc", command: bin("tsc"), args: ["-p", "tsconfig.json"], cwd: app },
  ];
  if (template === "monorepo") steps.push({ name: "tsc packages/ui", command: bin("tsc"), args: ["-p", "packages/ui/tsconfig.json"], cwd: root });
  steps.push(
    // The repo's own rules, type-aware. Tailwind's add-on imports app.css for
    // its side effect, which no-unassigned-import flags; a new app has no
    // oxlint config, so it gets no disable comment for it.
    {
      name: "oxlint",
      command: bin("oxlint"),
      args: ["-c", join(repo, "oxlint.config.ts"), "--tsconfig", join(app, "tsconfig.json"), "-A", "import/no-unassigned-import", "."],
      cwd: root,
    },
    { name: "go vet", command: "go", args: ["vet", "./..."], cwd: root },
    { name: "go build", command: "go", args: ["build", "-o", join(root, "bin") + "/", "./..."], cwd: root },
  );
  if (layout.standaloneApi && layout.apiDir !== undefined) {
    // The standalone API has no GoSolid imports, so it builds without cgo.
    steps.push({ name: "go build api (no cgo)", command: "go", args: ["build", "-o", join(root, "bin", "api-nocgo"), `./${layout.apiDir}`], cwd: root, env: { CGO_ENABLED: "0" } });
  }
  // ssr_test.go skips without dist/ssr.js. vite build wrote it, so a skip is a failure.
  steps.push({ name: "go test", command: "go", args: ["test", "-v", "./..."], cwd: root, reject: /--- SKIP/ });
  return steps;
}

// The apps' go commands use the module cache the SDK build filled. go/go.sum
// already vouches for what is in it, so the checksum database isn't needed.
const offline = { GOPROXY: "off", GOSUMDB: "off" };

interface Outcome {
  readonly name: string;
  readonly results: readonly StepResult[];
  readonly ok: boolean;
}

async function check(work: string, variant: (typeof variants)[number], gosolid: string): Promise<Outcome> {
  const { name, ...options } = variant;
  createApp({ ...options, dir: name, pm: "bun" }, work);
  const root = join(work, name);
  const monorepo = variant.template === "monorepo";
  linkModules(root, monorepo ? ["apps/web", "packages/ui"] : ["."]);
  appendFileSync(join(root, "go.mod"), `\nreplace github.com/lunarhue/gosolid/go => ${join(repo, "go")}\n`);
  const results: StepResult[] = [];
  for (const step of stepsFor(root, variant, gosolid)) {
    const result = await runStep({ ...step, env: { ...offline, ...step.env } });
    results.push(result);
    if (result.code !== 0) return { name, results, ok: false };
  }
  return { name, results, ok: true };
}

const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)}s`;

async function main(args: readonly string[]): Promise<number> {
  const keep = args.includes("--keep");
  const argv = args.filter((arg) => arg !== "--keep");
  const unknown = argv.filter((name) => !variants.some((variant) => variant.name === name));
  if (unknown.length > 0) {
    console.error(`verify-templates: no variant ${unknown.join(", ")}. Variants: ${variants.map((variant) => variant.name).join(", ")}`);
    return 2;
  }
  const chosen = argv.length === 0 ? variants : variants.filter((variant) => argv.includes(variant.name));
  for (const dir of ["router", "vite"]) {
    if (!existsSync(join(repo, "packages", dir, "dist"))) {
      console.error(`verify-templates: packages/${dir}/dist is missing: run bun run build first`);
      return 2;
    }
  }
  const work = mkdtempSync(join(tmpdir(), "create-gosolid-verify-"));
  const started = performance.now();
  try {
    // One gosolid binary for every app, and a warm build cache for the
    // SDK, so the apps don't each compile QuickJS at the same time.
    const gosolid = join(work, "gosolid");
    const warm = await Promise.all([
      runStep({ name: "build gosolid", command: "go", args: ["build", "-o", gosolid, "./cmd/gosolid"], cwd: join(repo, "go") }),
      runStep({ name: "warm go cache", command: "go", args: ["build", "./..."], cwd: join(repo, "go") }),
    ]);
    for (const result of warm) {
      if (result.code !== 0) {
        console.error(`verify-templates: ${result.step.name} failed\n${result.output}`);
        return 1;
      }
    }
    const outcomes = await Promise.all(chosen.map((variant) => check(work, variant, gosolid)));
    for (const outcome of outcomes) {
      const steps = outcome.results.map((r) => `${r.code === 0 ? "✓" : "✗"} ${r.step.name} ${seconds(r.ms)}`).join(", ");
      console.log(`${outcome.ok ? "ok  " : "FAIL"} ${outcome.name}: ${steps}`);
    }
    const failed = outcomes.filter((outcome) => !outcome.ok);
    for (const outcome of failed) {
      const last = outcome.results.at(-1);
      if (last === undefined) continue;
      console.error(`\n--- ${outcome.name}: ${last.step.name} (exit ${last.code}) in ${last.step.cwd.replace(work, "<tmp>")}\n${last.output.trimEnd()}`);
    }
    console.log(`\n${outcomes.length - failed.length}/${outcomes.length} apps passed in ${seconds(performance.now() - started)}`);
    return failed.length === 0 ? 0 : 1;
  } finally {
    if (keep) console.log(`kept the apps in ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
}

process.exitCode = await main(process.argv.slice(2));
