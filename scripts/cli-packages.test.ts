import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  binaryName,
  cliTargets,
  optionalDependencies,
  packageName,
  platformManifest,
  syncOptionalDependencies,
} from "./cli-packages.js";

const cliManifest = readFileSync(new URL("../packages/cli/package.json", import.meta.url), "utf8");

describe("cliTargets", () => {
  it("covers the six release platforms", () => {
    expect(cliTargets.map(packageName)).toEqual([
      "@lunarhue/gosolid-cli-darwin-arm64",
      "@lunarhue/gosolid-cli-darwin-x64",
      "@lunarhue/gosolid-cli-linux-arm64",
      "@lunarhue/gosolid-cli-linux-x64",
      "@lunarhue/gosolid-cli-win32-arm64",
      "@lunarhue/gosolid-cli-win32-x64",
    ]);
    expect(cliTargets.map((target) => `${target.goos}/${target.goarch}`)).toEqual([
      "darwin/arm64",
      "darwin/amd64",
      "linux/arm64",
      "linux/amd64",
      "windows/arm64",
      "windows/amd64",
    ]);
  });

  it("gives Windows an .exe", () => {
    expect(cliTargets.map(binaryName).filter((name) => name.endsWith(".exe"))).toHaveLength(2);
  });
});

describe("platformManifest", () => {
  it("limits the package to its os and cpu", () => {
    const [target] = cliTargets;
    if (target === undefined) throw new Error("no targets");
    expect(platformManifest(target, "1.2.3")).toMatchObject({
      name: "@lunarhue/gosolid-cli-darwin-arm64",
      version: "1.2.3",
      os: ["darwin"],
      cpu: ["arm64"],
      files: ["bin"],
    });
  });
});

describe("syncOptionalDependencies", () => {
  it("leaves the committed package.json as it is", () => {
    expect(syncOptionalDependencies(cliManifest)).toBe(cliManifest);
  });

  it("pins every platform package to a bumped version and changes nothing else", () => {
    // A package.json.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const current = (JSON.parse(cliManifest) as { version: string }).version;
    const next = "9.9.9";
    const bumped = cliManifest.replace(`"version": "${current}"`, `"version": "${next}"`);
    const synced = syncOptionalDependencies(bumped);
    // A package.json.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const parsed = JSON.parse(synced) as { optionalDependencies: Record<string, string> };
    expect(parsed.optionalDependencies).toEqual(optionalDependencies(next));
    expect(synced.replaceAll(`": "${next}"`, `": "${current}"`)).toBe(cliManifest);
  });

  it("rejects a manifest without the block", () => {
    expect(() => syncOptionalDependencies('{ "version": "1.0.0" }')).toThrow("no optionalDependencies");
  });
});
