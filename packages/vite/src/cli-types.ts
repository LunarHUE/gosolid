// CLI entry logic for `gosolid-vite`. Kept free of Vite imports so
// `gosolid-vite types` runs fast in CI and editor tasks without booting Vite.
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { scanRoutes } from "./routes.js";
import { writeRouteTypes } from "./typegen.js";

/** Streams and working directory for `runCli`, overridable in tests. */
export interface CliIO {
  readonly cwd?: string;
  readonly out?: (line: string) => void;
  readonly err?: (line: string) => void;
}

const DEFAULT_ROUTES_DIR = "src/routes";
const DEFAULT_GENERATED_DIR = ".gosolid";

const usage = `Usage: gosolid-vite types [options]

Generate .gosolid route types without starting Vite.

Options:
  --routes <dir>   Routes directory relative to root (default: ${DEFAULT_ROUTES_DIR})
  --out <dir>      Output directory relative to root (default: ${DEFAULT_GENERATED_DIR})
  --root <dir>     App root directory (default: current working directory)
  -h, --help       Show this help message`;

interface ParsedArgs {
  readonly help: boolean;
  readonly command?: string;
  readonly routesDir: string;
  readonly generatedDir: string;
  readonly root: string;
  readonly error?: string;
}

function takeValue(
  flag: string,
  inline: string | undefined,
  next: string | undefined,
): { value?: string; error?: string; consumedNext: boolean } {
  if (inline !== undefined) {
    return inline === "" ? { error: `Missing value for ${flag}`, consumedNext: false } : { value: inline, consumedNext: false };
  }
  if (next === undefined || next.startsWith("-")) {
    return { error: `Missing value for ${flag}`, consumedNext: false };
  }
  return { value: next, consumedNext: true };
}

function parseArgs(argv: readonly string[], cwd: string): ParsedArgs {
  let command: string | undefined;
  let routesDir = DEFAULT_ROUTES_DIR;
  let generatedDir = DEFAULT_GENERATED_DIR;
  let root = cwd;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") {
      help = true;
      continue;
    }
    if (!arg.startsWith("-") && command === undefined) {
      command = arg;
      continue;
    }
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    const inline = eq === -1 ? undefined : arg.slice(eq + 1);
    const next = argv[i + 1];

    if (flag === "--routes" || flag === "--routes-dir") {
      const taken = takeValue(flag, inline, next);
      if (taken.error !== undefined) return { help: false, routesDir, generatedDir, root, error: taken.error };
      routesDir = taken.value ?? routesDir;
      if (taken.consumedNext) i += 1;
      continue;
    }
    if (flag === "--out" || flag === "--generated-dir") {
      const taken = takeValue(flag, inline, next);
      if (taken.error !== undefined) return { help: false, routesDir, generatedDir, root, error: taken.error };
      generatedDir = taken.value ?? generatedDir;
      if (taken.consumedNext) i += 1;
      continue;
    }
    if (flag === "--root") {
      const taken = takeValue(flag, inline, next);
      if (taken.error !== undefined) return { help: false, routesDir, generatedDir, root, error: taken.error };
      root = resolve(cwd, taken.value ?? ".");
      if (taken.consumedNext) i += 1;
      continue;
    }
    return { help: false, routesDir, generatedDir, root, error: `Unknown argument: ${arg}` };
  }

  return command === undefined ? { help, routesDir, generatedDir, root } : { help, command, routesDir, generatedDir, root };
}

/** Runs the `gosolid-vite` CLI and returns the process exit code. */
export function runCli(argv: readonly string[], io: CliIO = {}): number {
  const cwd = io.cwd ?? process.cwd();
  const out = io.out ?? ((line: string) => console.log(line));
  const err = io.err ?? ((line: string) => console.error(line));

  const parsed = parseArgs(argv, cwd);
  if (parsed.help) {
    out(usage);
    return 0;
  }
  if (parsed.error !== undefined) {
    err(`gosolid-vite: ${parsed.error}\n\n${usage}`);
    return 1;
  }
  if (parsed.command !== "types") {
    const detail = parsed.command === undefined ? "missing command" : `unknown command "${parsed.command}"`;
    err(`gosolid-vite: ${detail}\n\n${usage}`);
    return 1;
  }

  const routesAbs = resolve(parsed.root, parsed.routesDir);
  if (!existsSync(routesAbs)) {
    err(`gosolid-vite: routes directory does not exist: ${routesAbs}`);
    return 1;
  }

  try {
    const scanned = scanRoutes(parsed.routesDir, { root: parsed.root });
    const result = writeRouteTypes(parsed.root, scanned, {
      routesDir: parsed.routesDir,
      generatedDir: parsed.generatedDir,
    });
    if (result.written.length === 0 && result.removed.length === 0) {
      out(`gosolid-vite: route types up to date in ${parsed.generatedDir}`);
    } else {
      const parts: string[] = [];
      if (result.written.length > 0) parts.push(`wrote ${result.written.length} file${result.written.length === 1 ? "" : "s"}`);
      if (result.removed.length > 0) parts.push(`removed ${result.removed.length} stale file${result.removed.length === 1 ? "" : "s"}`);
      out(`gosolid-vite: ${parts.join(", ")} in ${parsed.generatedDir}`);
    }
    return 0;
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
