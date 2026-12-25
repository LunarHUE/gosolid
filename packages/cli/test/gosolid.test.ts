import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BINARY_PATH_ENV,
  PLATFORM_PACKAGES,
  binaryName,
  main,
  missingBinaryMessage,
  platformPackage,
  resolveBinary,
} from "../lib/gosolid.js";
import * as publicApi from "../lib/gosolid.js";
import { run } from "../lib/internal.js";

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

  it("trims repeated separators before skipping shims and preserves root entries", () => {
    const found = resolveBinary(
      host({
        env: { PATH: ":/app/node_modules/.bin///:////" },
        isExecutable: () => true,
      }),
    );
    expect(found).toEqual({ path: "/gosolid", source: "path" });
  });

  it("reads Path with semicolons on Windows", () => {
    const found = resolveBinary(
      host({
        platform: "win32",
        arch: "ia32",
        env: { Path: "C:\\Windows;C:\\Users\\me\\go\\bin\\/\\" },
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

/** How many listeners this process has for each forwarded signal. */
const signalListeners = () => ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => process.listenerCount(signal));

describe("run", () => {
  it("isn't part of the public API", () => {
    expect(Object.keys(publicApi).toSorted()).toEqual(
      ["BINARY_PATH_ENV", "PLATFORM_PACKAGES", "binaryName", "main", "missingBinaryMessage", "platformPackage", "resolveBinary"].toSorted(),
    );
  });

  it("waits for the binary and returns its exit code", async () => {
    const rt = { ...runtime(), spawn: () => Promise.resolve({ status: 3, signal: null }) };
    expect(await run([], rt)).toBe(3);
  });

  it("prints the missing-binary message and fails", async () => {
    const rt = runtime({ env: {}, isExecutable: () => false });
    expect(await run([], rt)).toBe(1);
    expect(rt.log.join("")).toBe(`${missingBinaryMessage("linux", "x64")}\n`);
  });

  it("re-raises the signal that killed the binary", async () => {
    const rt = runtime({ spawn: () => ({ status: null, signal: "SIGTERM" }) });
    expect(await run([], rt)).toBe(1);
    expect(rt.killed).toEqual(["SIGTERM"]);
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

  /** Starts the wrapper, in its own process group, on a binary running `script`, and waits for it to print ready. */
  async function start(script: string) {
    dir = mkdtempSync(join(tmpdir(), "gosolid-cli-"));
    const fake = join(dir, "gosolid");
    writeFileSync(fake, `#!${process.execPath}\n${script}\nsetInterval(() => {}, 1000);\nconsole.log("ready " + process.pid);\n`);
    chmodSync(fake, 0o755);
    const bin = fileURLToPath(new URL("../bin/gosolid.js", import.meta.url));
    const wrapper = spawn(process.execPath, [bin, "gen", "--watch"], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, [BINARY_PATH_ENV]: fake },
    });
    const closed = once(wrapper, "close");
    let output = "";
    wrapper.stdout.setEncoding("utf8").on("data", (text: string) => (output += text));
    await vi.waitFor(() => expect(output).toMatch(/^ready \d+\n/), { timeout: 10_000 });
    const pid = wrapper.pid;
    if (pid === undefined) throw new Error("the wrapper has no PID");
    return { pid, closed, output: () => output.replace(/^ready \d+\n/, "") };
  }

  // Logs each signal and exits 5 a little after the first.
  const graceful = `for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { console.log(s); setTimeout(() => process.exit(5), 50); });`;

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("passes on a %s sent to the wrapper alone, once", async (signal) => {
    const { pid, closed, output } = await start(graceful);
    process.kill(pid, signal);
    // close also waits for the binary, which holds the same stdout.
    expect(await closed).toEqual([5, null]);
    expect(output()).toBe(`${signal}\n`);
  });

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)("doesn't repeat a %s the process group already got", async (signal) => {
    const { pid, closed, output } = await start(graceful);
    process.kill(-pid, signal);
    expect(await closed).toEqual([5, null]);
    expect(output()).toBe(`${signal}\n`);
  });

  it("dies from the forwarded signal when the binary does", async () => {
    const { pid, closed } = await start("");
    process.kill(pid, "SIGHUP");
    expect(await closed).toEqual([null, "SIGHUP"]);
  });

  it("passes on a signal that arrives as the binary starts", async () => {
    // Signals the wrapper inside its spawn call, before any code after it runs.
    const preload = `import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const { spawn } = cp;
cp.spawn = (...args) => { const child = spawn(...args); process.kill(process.pid, "SIGTERM"); return child; };
syncBuiltinESMExports();`;
    // The binary may get the signal before it can listen, so only its end counts.
    dir = mkdtempSync(join(tmpdir(), "gosolid-cli-"));
    const fake = join(dir, "gosolid");
    writeFileSync(fake, "#!/bin/sh\nexec sleep 30\n");
    chmodSync(fake, 0o755);
    const bin = fileURLToPath(new URL("../bin/gosolid.js", import.meta.url));
    const wrapper = spawn(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, bin], {
      detached: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, [BINARY_PATH_ENV]: fake },
    });
    const { pid } = wrapper;
    if (pid === undefined) throw new Error("the wrapper has no PID");
    wrapper.stdout.resume();
    let closed = false;
    wrapper.on("close", () => (closed = true));
    try {
      // close waits for the binary too, which holds the same stdout.
      await vi.waitFor(() => expect(closed).toBe(true), { timeout: 4_000 });
      expect(wrapper.signalCode).toBe("SIGTERM");
    } finally {
      if (!closed) process.kill(-pid, "SIGKILL");
    }
  });

  it("removes its signal listeners when the binary can't start", async () => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-cli-"));
    const fake = join(dir, "gosolid");
    writeFileSync(fake, `#!${fileURLToPath(import.meta.url)}/sh\n`);
    chmodSync(fake, 0o755);
    vi.stubEnv(BINARY_PATH_ENV, fake);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const before = signalListeners();
    try {
      expect(await run([])).toBe(1);
      expect(stderr).toHaveBeenCalledWith(expect.stringMatching(/^gosolid: running .*ENOTDIR/));
      expect(signalListeners()).toEqual(before);
    } finally {
      stderr.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ["is missing", "/nonexistent/interpreter"],
    ["is beneath a regular file", `${fileURLToPath(import.meta.url)}/sh`],
  ])("reports a binary whose interpreter %s", (_name, interpreter) => {
    dir = mkdtempSync(join(tmpdir(), "gosolid-cli-"));
    const fake = join(dir, "gosolid");
    writeFileSync(fake, `#!${interpreter}\n`);
    chmodSync(fake, 0o755);
    const bin = fileURLToPath(new URL("../bin/gosolid.js", import.meta.url));
    const result = spawnSync(process.execPath, [bin], { encoding: "utf8", env: { ...process.env, [BINARY_PATH_ENV]: fake } });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^gosolid: running .*: spawn .*\n$/);
  });
});
