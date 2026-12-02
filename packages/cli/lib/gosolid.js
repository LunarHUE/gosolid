// @ts-check
// Finds the gosolid binary for this machine and runs it. The binary comes from
// one of the @lunarhue/gosolid-cli-<platform>-<arch> optional dependencies,
// the way esbuild and Biome ship theirs: the package manager installs only the
// one whose `os` and `cpu` match.
import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { createRequire } from "node:module";

/** Points at a gosolid binary to run instead of the platform package's. */
export const BINARY_PATH_ENV = "GOSOLID_BINARY_PATH";

// Set for the child. If the gosolid found on PATH is this wrapper again (a
// global install shim, say), the inner run sees it and stops instead of looping.
const WRAPPED_ENV = "GOSOLID_NPM_WRAPPER";

/** `${process.platform}-${process.arch}` to the package that ships its binary. */
export const PLATFORM_PACKAGES = Object.freeze({
  "darwin-arm64": "@lunarhue/gosolid-cli-darwin-arm64",
  "darwin-x64": "@lunarhue/gosolid-cli-darwin-x64",
  "linux-arm64": "@lunarhue/gosolid-cli-linux-arm64",
  "linux-x64": "@lunarhue/gosolid-cli-linux-x64",
  "win32-arm64": "@lunarhue/gosolid-cli-win32-arm64",
  "win32-x64": "@lunarhue/gosolid-cli-win32-x64",
});

/**
 * The package with the binary for a platform and CPU, or undefined when there
 * isn't one.
 * @param {string} platform
 * @param {string} arch
 * @returns {string | undefined}
 */
export function platformPackage(platform, arch) {
  const key = `${platform}-${arch}`;
  return Object.hasOwn(PLATFORM_PACKAGES, key) ? PLATFORM_PACKAGES[/** @type {keyof typeof PLATFORM_PACKAGES} */ (key)] : undefined;
}

/**
 * @param {string} platform
 * @returns {string}
 */
export function binaryName(platform) {
  return platform === "win32" ? "gosolid.exe" : "gosolid";
}

/**
 * What resolving reads from the machine. Tests pass their own.
 * @typedef {object} Host
 * @property {Record<string, string | undefined>} env
 * @property {string} platform
 * @property {string} arch
 * @property {(specifier: string) => string} resolvePackage Resolves a file in a
 *   package, as require.resolve does, and throws when it isn't installed.
 * @property {(file: string) => boolean} isExecutable
 */

/**
 * Where the binary is, and how it was found. `error` is a message for the user.
 * @typedef {{ path: string, source: "env" | "package" | "path" } | { error: string }} Resolution
 */

/**
 * Finds the binary: GOSOLID_BINARY_PATH, then the platform package, then
 * gosolid on PATH.
 * @param {Host} host
 * @returns {Resolution}
 */
export function resolveBinary(host) {
  const override = host.env[BINARY_PATH_ENV];
  if (override !== undefined && override !== "") {
    if (host.isExecutable(override)) return { path: override, source: "env" };
    return { error: `gosolid: ${BINARY_PATH_ENV} is ${override}, which isn't an executable file.` };
  }
  const pkg = platformPackage(host.platform, host.arch);
  const exe = binaryName(host.platform);
  if (pkg !== undefined) {
    try {
      const path = host.resolvePackage(`${pkg}/bin/${exe}`);
      if (host.isExecutable(path)) return { path, source: "package" };
    } catch {
      // Not installed. Try PATH.
    }
  }
  if (host.env[WRAPPED_ENV] === undefined) {
    const path = findOnPath(host);
    if (path !== undefined) return { path, source: "path" };
  }
  return { error: missingBinaryMessage(host.platform, host.arch) };
}

/**
 * gosolid on PATH, skipping node_modules/.bin, where the shim for this
 * package lives.
 * @param {Host} host
 * @returns {string | undefined}
 */
function findOnPath(host) {
  const windows = host.platform === "win32";
  // Windows spells it Path; process.env ignores case there, a plain object doesn't.
  const value = host.env["PATH"] ?? host.env["Path"] ?? "";
  for (const dir of value.split(windows ? ";" : ":")) {
    if (dir === "" || /node_modules[\\/]\.bin[\\/]?$/.test(dir)) continue;
    const file = `${dir.replace(/[\\/]+$/, "")}${windows ? "\\" : "/"}${binaryName(host.platform)}`;
    if (host.isExecutable(file)) return file;
  }
  return undefined;
}

/**
 * Tells the user why there's no binary and how to get one.
 * @param {string} platform
 * @param {string} arch
 * @returns {string}
 */
export function missingBinaryMessage(platform, arch) {
  const pkg = platformPackage(platform, arch);
  const why =
    pkg === undefined
      ? `@lunarhue/gosolid-cli has no binary for ${platform}-${arch}. It ships ${Object.keys(PLATFORM_PACKAGES).join(", ")}.`
      : `${pkg} isn't installed. It is an optional dependency of @lunarhue/gosolid-cli, so it goes missing when ` +
        "optional dependencies are skipped (npm --omit=optional, or a lockfile written on another platform). " +
        "Reinstall with them.";
  return [
    `gosolid: no binary for ${platform}-${arch}.`,
    why,
    "",
    "You can also install gosolid yourself:",
    "  go install github.com/lunarhue/gosolid/go/cmd/gosolid@latest",
    "  or download it from https://github.com/LunarHUE/gosolid/releases",
    `and put it on PATH, or set ${BINARY_PATH_ENV} to its path.`,
  ].join("\n");
}

/**
 * The result of running the binary, shaped like spawnSync's.
 * @typedef {{ status: number | null, signal: NodeJS.Signals | null, error?: Error }} SpawnResult
 */

/**
 * What `main` uses beyond resolving. Tests pass their own.
 * @typedef {Host & {
 *   spawn: (file: string, args: readonly string[], env: Record<string, string | undefined>) => SpawnResult,
 *   kill: (signal: NodeJS.Signals) => void,
 *   stderr: (text: string) => void,
 * }} Runtime
 */

/** @type {() => Runtime} */
function defaultRuntime() {
  const require = createRequire(import.meta.url);
  return {
    env: process.env,
    platform: process.platform,
    arch: process.arch,
    resolvePackage: (specifier) => require.resolve(specifier),
    isExecutable,
    spawn: (file, args, env) => spawnSync(file, args, { stdio: "inherit", env }),
    kill: (signal) => process.kill(process.pid, signal),
    stderr: (text) => process.stderr.write(text),
  };
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isExecutable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    if (process.platform !== "win32") accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Runs gosolid with `args` on this process's stdio and returns its exit code.
 * A binary killed by a signal kills this process with the same signal.
 * @param {readonly string[]} args
 * @param {Runtime} [runtime]
 * @returns {number}
 */
export function main(args, runtime = defaultRuntime()) {
  const found = resolveBinary(runtime);
  if ("error" in found) {
    runtime.stderr(`${found.error}\n`);
    return 1;
  }
  const result = runtime.spawn(found.path, args, { ...runtime.env, [WRAPPED_ENV]: "1" });
  if (result.error !== undefined) {
    runtime.stderr(`gosolid: running ${found.path}: ${result.error.message}\n`);
    return 1;
  }
  if (result.signal !== null) {
    runtime.kill(result.signal);
    return 1;
  }
  return result.status ?? 1;
}
