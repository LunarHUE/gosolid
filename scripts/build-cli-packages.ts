// Builds the @lunarhue/gosolid-cli-<os>-<cpu> packages, which carry the gosolid
// binary for @lunarhue/gosolid-cli. Run from the repo root:
//
//   bun run release:cli --out-dir <dir>                  cross-compile, write one package per platform
//   bun run release:cli --out-dir <dir> --binaries <bin> ... from <bin>/<goos>_<goarch>/gosolid[.exe] instead
//   bun run release:cli --out-dir <dir> --dry-run        ... then `npm publish --dry-run` each
//   bun run release:cli --out-dir <dir> --publish        ... then publish each version npm doesn't have yet
//   bun scripts/build-cli-packages.ts --sync             pin the CLI's optionalDependencies to its version
//
// Every platform package takes @lunarhue/gosolid-cli's version. `bun run release` publishes them
// before Changesets publishes the CLI, so the CLI never points at versions that don't exist.
// `bun run version` runs --sync after `changeset version` bumps the CLI.
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { binaryName, cliPackage, cliTargets, packageName, platformManifest, syncOptionalDependencies } from "./cli-packages.js";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const cliManifestPath = join(root, "packages", "cli", "package.json");

interface Args {
  outDir?: string;
  binaries?: string;
  mode: "build" | "dry-run" | "publish" | "sync";
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { mode: "build" };
  const setMode = (mode: Args["mode"]): void => {
    if (args.mode !== "build") throw new Error(`--${args.mode} and --${mode} don't go together.`);
    args.mode = mode;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    const value = (): string => {
      index += 1;
      const next = argv[index];
      if (next === undefined || next === "") throw new Error(`${arg} needs a directory.`);
      return resolve(next);
    };
    if (arg === "--out-dir") args.outDir = value();
    else if (arg === "--binaries") args.binaries = value();
    else if (arg === "--dry-run") setMode("dry-run");
    else if (arg === "--publish") setMode("publish");
    else if (arg === "--sync") setMode("sync");
    else throw new Error(`Unknown argument ${arg}.`);
  }
  if (args.mode !== "sync" && args.outDir === undefined) throw new Error("--out-dir needs a directory.");
  return args;
}

function run(command: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const result = spawnSync(command, args, { cwd: options.cwd ?? root, env: options.env ?? process.env, stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed with ${result.status ?? result.signal ?? "no status"}.`);
  }
}

/** True when npm already has this version, so publishing it again would fail. */
function published(name: string, version: string): boolean {
  const result = spawnSync("npm", ["view", `${name}@${version}`, "version"], { cwd: root, encoding: "utf8" });
  return result.status === 0 && result.stdout.trim() === version;
}

const args = parseArgs(process.argv.slice(2));
const cliManifest = readFileSync(cliManifestPath, "utf8");

if (args.mode === "sync") {
  const synced = syncOptionalDependencies(cliManifest);
  if (synced !== cliManifest) writeFileSync(cliManifestPath, synced);
  console.log(`${cliPackage}: optionalDependencies pinned to its version.`);
  process.exit(0);
}

// A package.json is JSON of this shape, or a superset of it.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const { version } = JSON.parse(cliManifest) as { version: string };
if (syncOptionalDependencies(cliManifest) !== cliManifest) {
  throw new Error(`${cliPackage}'s optionalDependencies don't match its version. Run bun scripts/build-cli-packages.ts --sync.`);
}

const outDir = args.outDir ?? "";
mkdirSync(outDir, { recursive: true });
// A stale package from an earlier run could end up published.
if (readdirSync(outDir).length > 0) throw new Error(`${outDir} is not empty.`);

const dirs: { name: string; dir: string }[] = [];
for (const target of cliTargets) {
  const name = packageName(target);
  const dir = join(outDir, `${target.os}-${target.cpu}`);
  const binary = join(dir, "bin", binaryName(target));
  mkdirSync(dirname(binary), { recursive: true });

  if (args.binaries === undefined) {
    // No cgo, so one machine builds every platform.
    run("go", ["build", "-trimpath", "-ldflags", `-s -w -X main.version=v${version}`, "-o", binary, "./cmd/gosolid"], {
      cwd: join(root, "go"),
      env: { ...process.env, CGO_ENABLED: "0", GOOS: target.goos, GOARCH: target.goarch },
    });
  } else {
    const source = join(args.binaries, `${target.goos}_${target.goarch}`, binaryName(target));
    if (!existsSync(source)) throw new Error(`No binary for ${target.goos}/${target.goarch} at ${source}.`);
    copyFileSync(source, binary);
  }
  chmodSync(binary, 0o755);

  writeFileSync(join(dir, "package.json"), `${JSON.stringify(platformManifest(target, version), undefined, 2)}\n`);
  writeFileSync(
    join(dir, "README.md"),
    `# ${name}\n\nThe gosolid binary for ${target.os}-${target.cpu}. Install [\`${cliPackage}\`](https://www.npmjs.com/package/${cliPackage}) instead; it depends on this package and runs the binary.\n`,
  );
  copyFileSync(join(root, "LICENSE"), join(dir, "LICENSE"));
  dirs.push({ name, dir });
  console.log(`Built ${name}@${version}: ${dir}`);
}

for (const { name, dir } of dirs) {
  if (args.mode === "dry-run") {
    run("npm", ["publish", dir, "--dry-run", "--access", "public"]);
  } else if (args.mode === "publish") {
    if (published(name, version)) console.log(`${name}@${version} is already on npm.`);
    else run("npm", ["publish", dir, "--access", "public"]);
  }
}
