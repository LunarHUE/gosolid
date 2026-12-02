import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BINARY_PATH_ENV,
  PLATFORM_PACKAGES,
  binaryName,
  main,
  missingBinaryMessage,
  platformPackage,
  resolveBinary,
} from "../lib/gosolid.js";

type Host = Parameters<typeof resolveBinary>[0];
type Runtime = NonNullable<Parameters<typeof main>[1]>;

/** A Linux x64 machine with nothing installed and an empty PATH. */
function host(overrides: Partial<Host> = {}): Host {
  return {
    env: {},
    platform: "linux",
    arch: "x64",
    resolvePackage: (specifier) => {
      throw new Error(`Cannot find module ${specifier}`);
    },
    isExecutable: () => false,
    ...overrides,
  };
}

describe("platformPackage", () => {
  it("maps every supported platform to its package", () => {
    expect(platformPackage("linux", "x64")).toBe("@lunarhue/gosolid-cli-linux-x64");
    expect(platformPackage("linux", "arm64")).toBe("@lunarhue/gosolid-cli-linux-arm64");
    expect(platformPackage("darwin", "arm64")).toBe("@lunarhue/gosolid-cli-darwin-arm64");
    expect(platformPackage("darwin", "x64")).toBe("@lunarhue/gosolid-cli-darwin-x64");
    expect(platformPackage("win32", "x64")).toBe("@lunarhue/gosolid-cli-win32-x64");
    expect(platformPackage("win32", "arm64")).toBe("@lunarhue/gosolid-cli-win32-arm64");
  });

  it("has nothing for other platforms", () => {
    expect(platformPackage("linux", "ia32")).toBeUndefined();
    expect(platformPackage("freebsd", "x64")).toBeUndefined();
    expect(platformPackage("constructor", "")).toBeUndefined();
  });

  it("matches the optional dependencies, at the package's own version", () => {
    // A package.json is JSON of this shape, or a superset of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const manifest = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as {
      version: string;
      optionalDependencies: Record<string, string>;
    };
    const expected = Object.fromEntries([...PLATFORM_PACKAGES.values()].map((name) => [name, manifest.version]));
    expect(manifest.optionalDependencies).toEqual(expected);
  });

  it("names the binary gosolid.exe on Windows only", () => {
    expect(binaryName("win32")).toBe("gosolid.exe");
    expect(binaryName("linux")).toBe("gosolid");
  });
});

describe("resolveBinary", () => {
  it("prefers GOSOLID_BINARY_PATH", () => {
    const found = resolveBinary(
      host({
        env: { [BINARY_PATH_ENV]: "/opt/gosolid" },
        resolvePackage: () => "/pkg/bin/gosolid",
        isExecutable: () => true,
      }),
    );
    expect(found).toEqual({ path: "/opt/gosolid", source: "env" });
  });

  it("reports a GOSOLID_BINARY_PATH that isn't executable instead of falling back", () => {
    const found = resolveBinary(
      host({ env: { [BINARY_PATH_ENV]: "/nope" }, isExecutable: (file) => file !== "/nope" }),
    );
    expect(found).toEqual({ error: expect.stringContaining("GOSOLID_BINARY_PATH is /nope") });
  });

  it("resolves the platform package's binary", () => {
    const asked: string[] = [];
    const found = resolveBinary(
      host({
        platform: "win32",
        arch: "arm64",
        resolvePackage: (specifier) => {
          asked.push(specifier);
          return `C:\\nm\\${specifier}`;
        },
        isExecutable: () => true,
      }),
    );
    expect(asked).toEqual(["@lunarhue/gosolid-cli-win32-arm64/bin/gosolid.exe"]);
    expect(found).toEqual({ path: "C:\\nm\\@lunarhue/gosolid-cli-win32-arm64/bin/gosolid.exe", source: "package" });
  });

  it("falls back to gosolid on PATH, skipping node_modules/.bin", () => {
    const found = resolveBinary(
      host({
        env: { PATH: "/app/node_modules/.bin:/usr/local/bin:/home/me/go/bin" },
        isExecutable: (file) => file === "/app/node_modules/.bin/gosolid" || file === "/home/me/go/bin/gosolid",
      }),
    );
    expect(found).toEqual({ path: "/home/me/go/bin/gosolid", source: "path" });
  });

  it("reads Path with semicolons on Windows", () => {
    const found = resolveBinary(
      host({
        platform: "win32",
        arch: "ia32",
        env: { Path: "C:\\Windows;C:\\Users\\me\\go\\bin\\" },
        isExecutable: (file) => file === "C:\\Users\\me\\go\\bin\\gosolid.exe",
      }),
    );
    expect(found).toEqual({ path: "C:\\Users\\me\\go\\bin\\gosolid.exe", source: "path" });
  });

  it("doesn't search PATH from inside a run it started", () => {
    const found = resolveBinary(
      host({ env: { PATH: "/usr/local/bin", GOSOLID_NPM_WRAPPER: "1" }, isExecutable: () => true }),
    );
    expect(found).toEqual({ error: missingBinaryMessage("linux", "x64") });
  });

  it("explains a skipped optional dependency", () => {
    const found = resolveBinary(host());
    expect("error" in found && found.error).toBe(missingBinaryMessage("linux", "x64"));
    const message = missingBinaryMessage("linux", "x64");
    expect(message).toContain("@lunarhue/gosolid-cli-linux-x64 isn't installed");
    expect(message).toContain("go install github.com/lunarhue/gosolid/go/cmd/gosolid@latest");
    expect(message).toContain("https://github.com/LunarHUE/gosolid/releases");
    expect(message).toContain("GOSOLID_BINARY_PATH");
  });

  it("explains an unsupported platform", () => {
    const message = missingBinaryMessage("freebsd", "x64");
    expect(message).toContain("has no binary for freebsd-x64");
    expect(message).toContain("linux-x64");
  });
});

/** A runtime whose GOSOLID_BINARY_PATH binary exits 0, recording stderr and kills. */
function runtime(overrides: Partial<Runtime> = {}): Runtime & { log: string[]; killed: string[] } {
  const log: string[] = [];
  const killed: string[] = [];
  return {
    ...host({ env: { [BINARY_PATH_ENV]: "/bin/gosolid" }, isExecutable: () => true }),
    spawn: () => ({ status: 0, signal: null }),
    kill: (signal) => killed.push(signal),
    stderr: (text) => log.push(text),
    ...overrides,
    log,
    killed,
  };
}

describe("main", () => {
  it("passes the arguments and returns the exit code", () => {
    const calls: unknown[] = [];
    const rt = runtime({
      spawn: (file, args, env) => {
        calls.push([file, args, env["GOSOLID_NPM_WRAPPER"]]);
        return { status: 3, signal: null };
      },
    });
    expect(main(["gen", "--watch"], rt)).toBe(3);
    expect(calls).toEqual([["/bin/gosolid", ["gen", "--watch"], "1"]]);
  });

  it("prints the missing-binary message and fails", () => {
    const rt = runtime({ env: {}, isExecutable: () => false });
    expect(main([], rt)).toBe(1);
    expect(rt.log.join("")).toBe(`${missingBinaryMessage("linux", "x64")}\n`);
  });

  it("fails when the binary can't start", () => {
    const rt = runtime({ spawn: () => ({ status: null, signal: null, error: new Error("EACCES") }) });
    expect(main([], rt)).toBe(1);
    expect(rt.log.join("")).toContain("running /bin/gosolid: EACCES");
  });

  it("re-raises the signal that killed the binary", () => {
    const rt = runtime({ spawn: () => ({ status: null, signal: "SIGINT" }) });
    expect(main([], rt)).toBe(1);
    expect(rt.killed).toEqual(["SIGINT"]);
  });
});

describe.skipIf(process.platform === "win32")("bin/gosolid.js", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  });

  it("forwards stdio and the exit code of GOSOLID_BINARY_PATH", () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-cli-"));
    const fake = join(dir, "gosolid");
    writeFileSync(fake, '#!/bin/sh\necho "args: $*"\necho oops >&2\nexit 7\n');
    chmodSync(fake, 0o755);
    const bin = fileURLToPath(new URL("../bin/gosolid.js", import.meta.url));
    const result = spawnSync(process.execPath, [bin, "gen", "--out", "x.ts"], {
      encoding: "utf8",
      env: { ...process.env, [BINARY_PATH_ENV]: fake },
    });
    expect(result.status).toBe(7);
    expect(result.stdout).toBe("args: gen --out x.ts\n");
    expect(result.stderr).toBe("oops\n");
  });
});
