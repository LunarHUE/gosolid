// Runs Go's native fuzz targets in go/ as a dedicated test lane.
//
// Usage:
//   bun run test:fuzz
//   bun run test:fuzz -- --fuzztime 30s
//   bun run test:fuzz -- --target FuzzValidatePath --fuzztime 15s
//   FUZZ_TIME=60s bun run test:fuzz
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

interface FuzzTarget {
  readonly pkg: string;
  readonly name: string;
}

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const goDir = join(root, "go");

function discoverTargets(): FuzzTarget[] {
  const targets: FuzzTarget[] = [];
  const entries = readdirSync(goDir, { recursive: true, encoding: "utf8" }).toSorted();
  for (const rel of entries) {
    if (!rel.endsWith("_test.go") || rel.includes("testdata")) continue;
    const full = join(goDir, rel);
    const source = readFileSync(full, "utf8");
    const pkgDir = dirname(rel);
    const pkg = pkgDir === "." ? "." : `./${pkgDir.split(sep).join("/")}`;
    for (const match of source.matchAll(/^func (Fuzz\w+)\(\w+\s+\*testing\.F\)/gm)) {
      const name = match[1];
      if (name !== undefined) targets.push({ pkg, name });
    }
  }
  return targets;
}

function parseArgs(argv: readonly string[]): { fuzztime: string; target?: string } {
  let fuzztime = process.env["FUZZ_TIME"] || "10s";
  let target: string | undefined;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") continue;
    if (arg === "--fuzztime" && argv[i + 1] !== undefined) {
      fuzztime = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--fuzztime=")) {
      fuzztime = arg.slice("--fuzztime=".length);
    } else if (arg === "--target" && argv[i + 1] !== undefined) {
      target = argv[i + 1]!;
      i += 1;
    } else if (arg?.startsWith("--target=")) {
      target = arg.slice("--target=".length);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(2);
    }
  }
  return target === undefined ? { fuzztime } : { fuzztime, target };
}

const { fuzztime, target: filter } = parseArgs(process.argv.slice(2));
const discovered = discoverTargets();
const selected = filter === undefined ? discovered : discovered.filter((entry) => entry.name === filter);

if (selected.length === 0) {
  console.error(
    filter === undefined
      ? `No Go fuzz targets found under ${relative(root, goDir)}`
      : `Unknown fuzz target ${filter}. Available: ${discovered.map((entry) => entry.name).join(", ")}`,
  );
  process.exit(1);
}

for (const entry of selected) {
  console.log(`\n==> fuzz ${entry.pkg} ${entry.name} (${fuzztime})`);
  const res = spawnSync("go", ["test", "-run=^$", `-fuzz=^${entry.name}$`, `-fuzztime=${fuzztime}`, entry.pkg], {
    cwd: goDir,
    stdio: "inherit",
  });
  if (res.status !== 0) process.exit(res.status ?? 1);
}
