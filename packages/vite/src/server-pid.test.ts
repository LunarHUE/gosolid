import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PID_FILE, readPidFile, removePidFile, runsBinary, stopRecordedServer, writePidFile } from "./server-pid.js";

const dirs: string[] = [];
const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Go module folder whose `.gosolid/tmp/server` is a copy of node, so a test can run it as the dev server. */
function project(): { dir: string; binary: string; pidFile: string } {
  const dir = mkdtempSync(join(tmpdir(), "gosolid-pid-"));
  dirs.push(dir);
  mkdirSync(join(dir, ".gosolid", "tmp"), { recursive: true });
  const binary = join(dir, ".gosolid", "tmp", "server");
  installNode(binary);
  return { dir, binary, pidFile: join(dir, PID_FILE) };
}

function installNode(to: string): void {
  try {
    linkSync(process.execPath, to);
  } catch {
    copyFileSync(process.execPath, to);
  }
}

/** Starts `command` in its own process group, the way the plugin starts the server, and resolves once it prints ready. */
async function start(command: string, args: readonly string[]): Promise<ChildProcess & { pid: number }> {
  const child = spawn(command, [...args], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  await new Promise<void>((done, fail) => {
    child.stdout?.once("data", () => done());
    child.once("error", fail);
  });
  const { pid } = child;
  if (pid === undefined) throw new Error("no pid");
  return Object.assign(child, { pid });
}

const serve = (binary: string, script = "") => start(binary, ["-e", `${script}; console.log("ready"); setInterval(() => {}, 1000)`]);
const exited = (child: ChildProcess) => (child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((done) => child.once("exit", () => done())));

describe.skipIf(process.platform === "win32")("server.pid", () => {
  it("writes the record, and removes it only while it still names the same pid", () => {
    const { binary, pidFile } = project();
    writePidFile(pidFile, { pid: 4242, binary });
    expect(JSON.parse(readFileSync(pidFile, "utf8"))).toEqual({ pid: 4242, binary });
    expect(readPidFile(pidFile)).toEqual({ pid: 4242, binary });
    removePidFile(pidFile, 4243);
    expect(existsSync(pidFile)).toBe(true);
    removePidFile(pidFile, 4242);
    expect(existsSync(pidFile)).toBe(false);
  });

  it("does nothing without a PID file", async () => {
    const { pidFile } = project();
    expect(await stopRecordedServer(pidFile, 1000)).toEqual({ outcome: "missing" });
  });

  it("removes a PID file it can't trust without signalling anything", async () => {
    const { dir, binary, pidFile } = project();
    const other = await start("sh", ["-c", "echo ready; exec sleep 30"]);
    for (const text of ["not json", "{}", JSON.stringify({ pid: 0, binary }), JSON.stringify({ pid: "12", binary }), JSON.stringify({ pid: other.pid, binary: "/bin/sh" }), JSON.stringify({ pid: other.pid, binary: join(dir, "server") })]) {
      writeFileSync(pidFile, text);
      expect(await stopRecordedServer(pidFile, 1000)).toMatchObject({ outcome: "invalid" });
      expect(existsSync(pidFile)).toBe(false);
    }
    expect(other.exitCode).toBeNull();
  });

  it("removes the record of a server that is gone", async () => {
    const { binary, pidFile } = project();
    const old = await start(binary, ["-e", `console.log("ready")`]);
    await exited(old);
    writePidFile(pidFile, { pid: old.pid, binary });
    expect(await stopRecordedServer(pidFile, 1000)).toEqual({ outcome: "dead", pid: old.pid });
    expect(existsSync(pidFile)).toBe(false);
  });

  it("leaves a recycled PID that runs another program alone", async () => {
    const { binary, pidFile } = project();
    const other = await start("sh", ["-c", "echo ready; exec sleep 30"]);
    writePidFile(pidFile, { pid: other.pid, binary });
    expect(runsBinary(other.pid, binary)).toBe(false);
    expect(await stopRecordedServer(pidFile, 1000)).toEqual({ outcome: "foreign", pid: other.pid });
    expect(existsSync(pidFile)).toBe(false);
    await new Promise((done) => setTimeout(done, 100));
    expect(other.exitCode).toBeNull();
    expect(other.signalCode).toBeNull();
  });

  it("stops a leftover server with SIGTERM", async () => {
    const { binary, pidFile } = project();
    const old = await serve(binary);
    writePidFile(pidFile, { pid: old.pid, binary });
    expect(runsBinary(old.pid, binary)).toBe(true);
    expect(await stopRecordedServer(pidFile, 5000)).toEqual({ outcome: "stopped", pid: old.pid });
    await exited(old);
    expect(old.signalCode).toBe("SIGTERM");
    expect(existsSync(pidFile)).toBe(false);
  });

  it("still knows the server after its binary was rebuilt", async () => {
    const { binary, pidFile } = project();
    const old = await serve(binary);
    installNode(`${binary}.new`);
    renameSync(`${binary}.new`, binary);
    writePidFile(pidFile, { pid: old.pid, binary });
    expect(await stopRecordedServer(pidFile, 5000)).toEqual({ outcome: "stopped", pid: old.pid });
    await exited(old);
  });

  it("kills a leftover server that ignores SIGTERM after the timeout", async () => {
    const { binary, pidFile } = project();
    const old = await serve(binary, `process.on("SIGTERM", () => {})`);
    writePidFile(pidFile, { pid: old.pid, binary });
    const before = Date.now();
    expect(await stopRecordedServer(pidFile, 200)).toEqual({ outcome: "stopped", pid: old.pid });
    expect(Date.now() - before).toBeGreaterThanOrEqual(150);
    await exited(old);
    expect(old.signalCode).toBe("SIGKILL");
  });
});
