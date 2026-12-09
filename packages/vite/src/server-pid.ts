import { spawnSync } from "node:child_process";
import { readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";

/**
 * The file that records the running dev server, relative to the `go`
 * option's `dir`, beside the binary. It holds JSON, `{"pid":123,"binary":"/abs/.gosolid/tmp/server"}`,
 * and `gosolid stop` reads the same file.
 */
export const PID_FILE = join(".gosolid", "tmp", "server.pid");

/** What the PID file holds. */
export interface PidRecord {
  readonly pid: number;
  /** The absolute path the server was started from. */
  readonly binary: string;
}

/**
 * What `stopRecordedServer` found: no file, a file it couldn't read, a PID
 * that is gone, a PID that now belongs to another program, a server it
 * stopped, or one that outlived SIGKILL.
 */
export type StopOutcome = "missing" | "invalid" | "dead" | "foreign" | "stopped" | "stuck";

export interface StopResult {
  readonly outcome: StopOutcome;
  readonly pid?: number | undefined;
}

/** Records a started server. Unix only, since only there is the server in its own process group. */
export function writePidFile(file: string, record: PidRecord): void {
  if (process.platform === "win32") return;
  try {
    writeFileSync(file, `${JSON.stringify(record)}\n`);
  } catch {
    // Without the file the next run can't clean up after a crash, nothing worse.
  }
}

/** Removes the PID file if it still records `pid`, so a newer server's record stays. */
export function removePidFile(file: string, pid: number): void {
  try {
    if (parse(readFileSync(file, "utf8")).pid === pid) rmSync(file, { force: true });
  } catch {
    // Gone already, or not ours to remove.
  }
}

/** The record in `file`, null if it isn't one this plugin wrote, or undefined without a file. */
export function readPidFile(file: string): PidRecord | null | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  try {
    const { pid, binary } = parse(text);
    // The binary must be the server beside the PID file, so an edited file
    // can't point the check at another program.
    if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 1 && typeof binary === "string" && isAbsolute(binary) && /^server(\.exe)?$/.test(basename(binary)) && sameDir(dirname(binary), dirname(file))) {
      return { pid, binary };
    }
  } catch {
    // Not JSON.
  }
  return null;
}

/** The fields of a JSON object, or none. */
const parse = (text: string): { pid?: unknown; binary?: unknown } => {
  const value: unknown = JSON.parse(text);
  return typeof value === "object" && value !== null ? value : {};
};

const sameDir = (a: string, b: string): boolean => {
  try {
    return realpathSync(a) === realpathSync(b);
  } catch {
    return false;
  }
};

/** Whether `pid` exists, ours to signal or not. */
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/**
 * Whether `pid` is running `binary`. Linux names the executable in
 * /proc/<pid>/exe, with symlinks resolved and " (deleted)" after a rebuilt
 * binary. Elsewhere `ps` prints the command line, which starts with the path
 * the plugin spawned.
 */
export function runsBinary(pid: number, binary: string): boolean {
  if (process.platform === "linux") {
    try {
      return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "") === join(realpathSync(dirname(binary)), basename(binary));
    } catch {
      return false;
    }
  }
  const command = spawnSync("ps", ["-ww", "-p", String(pid), "-o", "command="], { encoding: "utf8" }).stdout?.trim() ?? "";
  return command === binary || command.startsWith(`${binary} `);
}

/** Signals the server's process group, or the process alone if it doesn't lead one. */
const signal = (pid: number, name: NodeJS.Signals): void => {
  try {
    process.kill(-pid, name);
  } catch {
    try {
      process.kill(pid, name);
    } catch {
      // It exited.
    }
  }
};

const gone = async (pid: number, until: number): Promise<boolean> => {
  while (alive(pid)) {
    if (Date.now() >= until) return false;
    await new Promise((done) => setTimeout(done, 25));
  }
  return true;
};

/**
 * Stops the server `file` records, if it is still running the recorded
 * binary: SIGTERM to its process group, then SIGKILL after `timeout`
 * milliseconds. A PID now held by another program is left alone. The file
 * is removed unless the server outlived SIGKILL. Does nothing on Windows.
 */
export async function stopRecordedServer(file: string, timeout: number): Promise<StopResult> {
  if (process.platform === "win32") return { outcome: "missing" };
  const record = readPidFile(file);
  if (record === undefined) return { outcome: "missing" };
  const pid = record?.pid;
  const outcome = await stopRecord(record, timeout);
  if (outcome !== "stuck") rmSync(file, { force: true });
  return { outcome, pid };
}

async function stopRecord(record: PidRecord | null, timeout: number): Promise<StopOutcome> {
  if (record === null) return "invalid";
  const { pid, binary } = record;
  if (!alive(pid)) return "dead";
  if (!runsBinary(pid, binary)) return "foreign";
  signal(pid, "SIGTERM");
  if (!(await gone(pid, Date.now() + timeout))) {
    signal(pid, "SIGKILL");
    if (!(await gone(pid, Date.now() + 1000))) return "stuck";
  }
  // Anything the server started that outlived it goes too. Only the group:
  // the PID itself may already belong to someone else.
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // The group is empty.
  }
  return "stopped";
}
