// The npm packages that carry the gosolid binary, one per platform. Pure:
// build-cli-packages.ts builds and publishes them from this.

/** One platform package: npm's name for the platform and Go's. */
export interface CliTarget {
  /** process.platform, and the package's `os`. */
  readonly os: "darwin" | "linux" | "win32";
  /** process.arch, and the package's `cpu`. */
  readonly cpu: "arm64" | "x64";
  readonly goos: "darwin" | "linux" | "windows";
  readonly goarch: "amd64" | "arm64";
}

export const cliTargets: readonly CliTarget[] = [
  { os: "darwin", cpu: "arm64", goos: "darwin", goarch: "arm64" },
  { os: "darwin", cpu: "x64", goos: "darwin", goarch: "amd64" },
  { os: "linux", cpu: "arm64", goos: "linux", goarch: "arm64" },
  { os: "linux", cpu: "x64", goos: "linux", goarch: "amd64" },
  { os: "win32", cpu: "arm64", goos: "windows", goarch: "arm64" },
  { os: "win32", cpu: "x64", goos: "windows", goarch: "amd64" },
];

export const cliPackage = "@lunarhue/gosolid-cli";

export const packageName = (target: CliTarget): string => `${cliPackage}-${target.os}-${target.cpu}`;

export const binaryName = (target: CliTarget): string => (target.os === "win32" ? "gosolid.exe" : "gosolid");

/** The package.json of a platform package. */
export function platformManifest(target: CliTarget, version: string): Record<string, unknown> {
  return {
    name: packageName(target),
    version,
    description: `The gosolid binary for ${target.os}-${target.cpu}. Install ${cliPackage} instead, which picks this for you.`,
    license: "MIT",
    homepage: "https://github.com/LunarHUE/gosolid#readme",
    bugs: "https://github.com/LunarHUE/gosolid/issues",
    repository: {
      type: "git",
      url: "git+https://github.com/LunarHUE/gosolid.git",
      directory: "packages/cli",
    },
    os: [target.os],
    cpu: [target.cpu],
    files: ["bin"],
    // Yarn PnP would otherwise keep the binary inside a zip it can't run from.
    preferUnplugged: true,
    publishConfig: { access: "public" },
  };
}

/** The optional dependencies @lunarhue/gosolid-cli should have at `version`. */
export function optionalDependencies(version: string): Record<string, string> {
  return Object.fromEntries(cliTargets.map((target) => [packageName(target), version]));
}

/**
 * Rewrites the optionalDependencies block of the CLI's package.json to pin
 * every platform package to the CLI's own version, leaving the rest of the
 * text as it was. `changeset version` bumps the version but not these pins.
 */
export function syncOptionalDependencies(manifest: string): string {
  // A package.json is JSON of this shape, or a superset of it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const { version } = JSON.parse(manifest) as { version?: string };
  if (version === undefined) throw new Error(`${cliPackage} has no version.`);
  const block = /"optionalDependencies": \{[^}]*\}/;
  if (!block.test(manifest)) throw new Error(`${cliPackage} has no optionalDependencies block.`);
  const entries = Object.entries(optionalDependencies(version))
    .map(([name, range]) => `    ${JSON.stringify(name)}: ${JSON.stringify(range)}`)
    .join(",\n");
  return manifest.replace(block, `"optionalDependencies": {\n${entries}\n  }`);
}
