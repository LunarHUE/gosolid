import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ViteDevServer } from "vite";
import { codegenWatch, createCodegenRunner, type CodegenRunner } from "./dev.js";
import { createGoWatcher, type GoWatcher } from "./go-watch.js";
import { formatBlock, formatDone, formatEvent, formatGoLine, formatMs, resolveLogOptions, type GoStream, type LogMark, type ResolvedLogOptions } from "./logger.js";
import { PID_FILE, removePidFile, stopRecordedServer, writePidFile, type StopResult } from "./server-pid.js";

/** How the dev server builds, runs and restarts the Go server. */
export interface GoGoSolidOptions {
  /** The Go module directory, relative to the Vite root. Defaults to `.`. */
  readonly dir?: string;
  /** The package to build, relative to `dir`. Defaults to `.`. */
  readonly pkg?: string;
  /**
   * Where the Go server listens, and so where Vite proxies app requests.
   * Defaults to `127.0.0.1:8080`. The plugin doesn't tell the server: pass
   * it in `args` if your server takes a flag for it.
   */
  readonly addr?: string;
  /** Arguments for the Go server. */
  readonly args?: readonly string[];
  /**
   * More Go build tags for the dev server binary and `gosolid gen`, as a
   * list or a comma-separated string. The plugin always builds the server
   * with `gosolid_dev`, which compiles in the dev proxy, and adds these and
   * any `-tags` in `GOFLAGS` to it, since a `-tags` flag on the command line
   * would otherwise replace the one in `GOFLAGS`. `GOFLAGS` can come from the
   * environment or from `go env -w`, and is read once, when the dev server
   * starts. `gosolid gen` gets them through `GOFLAGS`, without `gosolid_dev`.
   * A `gen` shell command doesn't get these.
   */
  readonly tags?: readonly string[] | string;
  /**
   * More files whose changes rebuild the server, as globs, folders or files
   * relative to `dir`, such as `templates/**\/*.tmpl`, for files the server
   * reads at runtime. The `.go` files of every local package `pkg` (and
   * `gen.pkg`) build from, as `go list -deps` reports them, their
   * `//go:embed` files, `go.mod`, `go.sum` and `go.work` are always watched.
   * Folders `.gitignore` in `dir` ignores are skipped, and symlinks are never
   * followed.
   */
  readonly watch?: readonly string[];
  /**
   * The URL of a Go server you run yourself, under Delve or `air` for
   * example. The plugin then proxies to it and runs codegen, but doesn't
   * build or start Go. The `GOSOLID_GO_SERVER` environment variable sets the
   * same thing and wins over this.
   */
  readonly external?: string;
  /**
   * Codegen before each build. `true`, the default, runs `gosolid gen` in
   * `dir` on `pkg`, through `go run` when `gosolid` isn't on the `PATH`, and
   * writes `.gosolid/capabilities.gen.d.ts`. An object runs the same command
   * on another package or into another file. A string is a shell command run
   * from the Vite root instead. `false` turns it off.
   */
  readonly gen?: boolean | string | GoGenOptions;
}

/** Where the dev server's `gosolid gen` reads and writes. */
export interface GoGenOptions {
  /** The package `gosolid gen` analyzes, relative to `dir`. Defaults to the `go` option's `pkg`. */
  readonly pkg?: string;
  /** The file it writes, relative to the Vite root. Defaults to `.gosolid/capabilities.gen.d.ts`. */
  readonly out?: string;
}

/** A command for `GoDevDeps`. */
export interface GoCommand {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  /** Added to the dev server's own environment. */
  readonly env?: Readonly<Record<string, string>>;
  /** Runs `command` through a shell, ignoring `args`. */
  readonly shell?: boolean;
  /** For `start`: where to record the server's PID while it runs. */
  readonly pidFile?: string;
}

/** A Go server started by `GoDevDeps.start`. */
export interface GoProcess {
  /** Resolves with the exit code, or null after a signal, once the process has exited. */
  readonly exited: Promise<number | null>;
  /** Asks the process to exit with SIGTERM, kills it with SIGKILL after the timeout, and resolves once it has exited. */
  readonly stop: (timeout: number) => Promise<void>;
  /** Sends a signal right away, for when the dev server itself is exiting. */
  readonly kill: (signal: NodeJS.Signals) => void;
}

/** How a command run to completion went. */
export interface RunResult {
  readonly code: number;
  /** Everything it wrote to stdout and stderr. */
  readonly output: string;
}

/** What the supervisor runs commands with. Tests swap in fakes. */
export interface GoDevDeps {
  /** Runs a command to completion, capturing its output. */
  readonly run: (cmd: GoCommand) => Promise<RunResult>;
  /** Starts the Go server. */
  readonly start: (cmd: GoCommand) => GoProcess;
  /** Whether `gosolid` is on the `PATH`. */
  readonly hasGosolid: () => boolean;
  /** Stops a server an earlier run left behind, as `pidFile` records it. */
  readonly stopStale: (pidFile: string) => Promise<StopResult>;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
}

/** The `go` options with every default filled in and paths made absolute. */
export interface ResolvedGoOptions {
  readonly dir: string;
  readonly pkg: string;
  readonly addr: string;
  readonly args: readonly string[];
  /** The `tags` option, without `gosolid_dev`. */
  readonly tags: readonly string[];
  /** The `GOFLAGS` the go command uses: the environment's, until `installGoDev` asks go, which also knows what `go env -w` saved. */
  readonly goflags: string;
  readonly watch: readonly string[];
  readonly external: string | undefined;
  readonly gen: boolean | string | GoGenOptions;
}

/** Fills in the `go` defaults against the Vite root. `GOSOLID_GO_SERVER` in `env` overrides `external`. */
export function resolveGoOptions(root: string, options: GoGoSolidOptions = {}, env: NodeJS.ProcessEnv = process.env): ResolvedGoOptions {
  const external = env.GOSOLID_GO_SERVER || options.external;
  return {
    dir: resolve(root, options.dir ?? "."),
    pkg: options.pkg ?? ".",
    addr: options.addr ?? "127.0.0.1:8080",
    args: options.args ?? [],
    tags: [...new Set(splitTags(options.tags))].filter((tag) => tag !== DEV_TAG),
    goflags: env.GOFLAGS ?? "",
    watch: options.watch ?? [],
    external: external === undefined || external === "" ? undefined : withScheme(external),
    gen: options.gen ?? true,
  };
}

const splitTags = (tags: readonly string[] | string | undefined): string[] =>
  (typeof tags === "string" ? [tags] : (tags ?? [])).flatMap((tag) => tag.split(/[\s,]+/)).filter((tag) => tag !== "");

/** Splits `GOFLAGS` the way go does: on spaces, with single or double quotes around a whole field and no escapes. */
const splitGoflags = (goflags: string): string[] => [...goflags.matchAll(/'([^']*)'|"([^"]*)"|[^ \t\r\n]+/g)].map((m) => m[1] ?? m[2] ?? m[0]);

/** The build tags `GOFLAGS` sets. As in go, the last `-tags` replaces earlier ones. */
function goflagsTags(goflags: string): string[] {
  const value = splitGoflags(goflags)
    .map((field) => /^--?tags=([^]*)$/.exec(field)?.[1])
    .filter((tags) => tags !== undefined)
    .at(-1);
  // go accepts the old space-separated form too, with quotes around each tag.
  return splitTags(splitGoflags(value ?? ""));
}

/** The `GOFLAGS` go reports in `go.dir`, from the environment or saved by `go env -w`, or `go.goflags` when it can't say. */
async function reportedGoflags(go: ResolvedGoOptions, run: GoDevDeps["run"]): Promise<string> {
  try {
    const { code, output } = await run({ command: "go", args: ["env", "-json", "GOFLAGS"], cwd: go.dir });
    // go may first write about a toolchain download.
    const json = /^\{[^]*^\}/m.exec(output)?.[0];
    if (code !== 0 || json === undefined) return go.goflags;
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null && "GOFLAGS" in value && typeof value.GOFLAGS === "string" ? value.GOFLAGS : go.goflags;
  } catch {
    return go.goflags;
  }
}

const withScheme = (target: string): string => (target.includes("://") ? target : `http://${target}`);

/** The URL Vite proxies app requests to: `external`, or the server's `addr`. */
export function goTarget(go: ResolvedGoOptions): string {
  return go.external ?? withScheme(go.addr.startsWith(":") ? `127.0.0.1${go.addr}` : go.addr);
}

/** The `GOSOLID_DEV` URL for a dev server bound to `address`. */
export function devUrlFor(address: AddressInfo): string {
  const wildcard = address.address === "::" || address.address === "0.0.0.0";
  const host = wildcard ? "127.0.0.1" : address.family === "IPv6" ? `[${address.address}]` : address.address;
  return `http://${host}:${address.port}`;
}

/** The file `gosolid gen` writes in the generated folder. */
export const CAPABILITIES_FILE = "capabilities.gen.d.ts";

/** The binary the supervisor builds, relative to `dir`. */
export const SERVER_BINARY = join(".gosolid", "tmp", process.platform === "win32" ? "server.exe" : "server");

/** The build tag that compiles the dev proxy into the Go server. */
export const DEV_TAG = "gosolid_dev";

/** The `-tags` flag the dev server binary is built with: `gosolid_dev`, the tags in `GOFLAGS`, then the `tags` option. */
export function devTagsFlag(go: Pick<ResolvedGoOptions, "tags" | "goflags">): string {
  return `-tags=${[...new Set([DEV_TAG, ...goflagsTags(go.goflags), ...go.tags])].join(",")}`;
}

/** The linker flags the dev server binary is built with: no symbol table, no DWARF. */
export const DEV_LDFLAGS = "-ldflags=-s -w";

/** How long the old server gets to exit after SIGTERM before it is killed, in milliseconds. */
export const STOP_TIMEOUT = 5000;

const ignoredDirs = new Set([".git", "node_modules", ".gosolid", "dist"]);

const pkgTarget = (pkg: string): string => {
  const slashed = pkg.split(sep).join("/");
  return slashed === "." || isAbsolute(pkg) || slashed.startsWith("./") || slashed.startsWith("../") ? pkg : `./${slashed}`;
};

/** The built-in `gosolid gen`'s settings: `{}` for `true`, the object itself, or undefined for a custom command or none. */
const builtinGen = (go: Pick<ResolvedGoOptions, "gen">): GoGenOptions | undefined => (typeof go.gen === "object" ? go.gen : go.gen === true ? {} : undefined);

/** The file the built-in `gosolid gen` writes: the `gen` object's `out` against the root, or `fallback`. */
export function resolveGenOut(root: string, go: Pick<ResolvedGoOptions, "gen">, fallback: string): string {
  const out = builtinGen(go)?.out;
  return out === undefined ? fallback : resolve(root, out);
}

/**
 * The packages whose `go list -deps` graph the dev server watches, as `go
 * list` targets: `pkg`, and `gen.pkg` when codegen analyzes another package.
 */
export function watchedPackages(go: Pick<ResolvedGoOptions, "pkg" | "gen">): string[] {
  const genPkg = builtinGen(go)?.pkg;
  return [...new Set([pkgTarget(go.pkg), ...(genPkg === undefined ? [] : [pkgTarget(genPkg)])])];
}

/** Settings for `createGoDev`. */
export interface GoDevOptions {
  readonly root: string;
  readonly go: ResolvedGoOptions;
  /** Where the Go server reaches Vite. */
  readonly devUrl: string;
  /** Where `gosolid gen` writes, absolute, unless `go.gen` names another file. */
  readonly genOut: string;
  /** How long to wait for more changes before rebuilding, in milliseconds. Defaults to 100. */
  readonly delay?: number;
  /** Whether lifecycle lines are colored. Defaults to no color. */
  readonly log?: Pick<ResolvedLogOptions, "color">;
  /** Runs after every cycle, built or not, before `idle` resolves. `installGoDev` refreshes its watched folders here. */
  readonly afterCycle?: () => Promise<void> | void;
}

/** What `createGoDev` returns. */
export interface GoDev {
  /** Whether a change to `file` (absolute) could rebuild: any `.go` file under `dir` or a `watch` glob. `installGoDev` narrows this to the package graph. */
  readonly matches: (file: string) => boolean;
  /** The folders `matches` covers, recursively. `installGoDev` doesn't watch these; it watches the package graph's folders one by one. */
  readonly dirs: readonly string[];
  /** Asks for codegen, a build and a restart once changes settle. `file` is the change that asked, for the log. */
  readonly trigger: (file?: string) => void;
  /** Resolves once no rebuild is waiting or in progress. */
  readonly idle: () => Promise<void>;
  /** Stops the Go server and cancels a rebuild that hasn't started. */
  readonly close: () => Promise<void>;
  /** Signals the Go server right away. */
  readonly kill: (signal: NodeJS.Signals) => void;
}

/**
 * Keeps a freshly built Go server running beside the dev server. Each
 * trigger runs codegen, builds `.gosolid/tmp/server` and swaps the running
 * server for the new one. A failed build leaves the old server running. With
 * `external` set it only runs codegen.
 */
export function createGoDev(options: GoDevOptions, deps: GoDevDeps): GoDev {
  const { go, root } = options;
  const watch = codegenWatch(go.dir, ["**/*.go", ...go.watch]);
  const builtin = builtinGen(go);
  const genOut = resolveGenOut(root, go, options.genOut);
  const matches = (file: string): boolean => {
    const rel = relative(go.dir, file);
    if (file === genOut || file.endsWith("_test.go")) return false;
    if (rel.split(sep).some((part) => ignoredDirs.has(part))) return false;
    return watch.matches(file);
  };

  let server: GoProcess | undefined;
  let closed = false;
  // Whether a server has ever started, so a rebuild says restarted.
  let ran = false;
  // The first change since the last cycle began, named when the next one starts.
  let pendingFile: string | undefined;
  const log = options.log ?? { color: false };
  const line = (mark: LogMark, text: string): string => formatEvent("go", mark, text, log);
  const binary = join(go.dir, SERVER_BINARY);
  const pidFile = join(go.dir, PID_FILE);
  let staleChecked = false;

  // A Vite that was killed, or a crashed terminal, can leave the last
  // server running and holding its port.
  const stopStale = async (): Promise<void> => {
    if (staleChecked) return;
    staleChecked = true;
    try {
      const { outcome, pid } = await deps.stopStale(pidFile);
      if (outcome === "stopped") deps.info(line("○", `stopped the server an earlier run left running (pid ${pid})`));
      if (outcome === "stuck") deps.warn(line("✗", `gosolid[GS415]: the server an earlier run left running (pid ${pid}) didn't stop`));
    } catch {
      // The new server reports a port still in use.
    }
  };

  // gosolid gen reads tags from GOFLAGS, which every release of it honors.
  // The last -tags wins, so it repeats the ones already there. Setting the
  // variable hides what `go env -w` saved, so the rest is kept as it was.
  const genEnv = (): Pick<GoCommand, "env"> => {
    if (go.tags.length === 0) return {};
    const tags = new Set([...goflagsTags(go.goflags), ...go.tags]);
    return { env: { GOFLAGS: `${go.goflags} -tags=${[...tags].join(",")}`.trim() } };
  };

  const genCommand = (): GoCommand | undefined => {
    if (typeof go.gen === "string") return { command: go.gen, args: [], cwd: root, shell: true };
    if (builtin === undefined) return undefined;
    const flags = ["gen", "--pkg", builtin.pkg ?? go.pkg, "--out", genOut];
    const tagged = genEnv();
    return deps.hasGosolid()
      ? { command: "gosolid", args: flags, cwd: go.dir, ...tagged }
      : { command: "go", args: ["run", "github.com/lunarhue/gosolid/go/cmd/gosolid", ...flags], cwd: go.dir, ...tagged };
  };

  /** Runs cmd, and on failure logs a red header with its output below in a red gutter. */
  const step = async (name: string, cmd: GoCommand): Promise<RunResult | undefined> => {
    try {
      const result = await deps.run(cmd);
      if (result.code === 0) return result;
      deps.error(line("✗", `gosolid[GS409]: ${name} failed (exit ${result.code})`) + formatBlock(result.output, "error", log));
    } catch (error) {
      deps.error(line("✗", `gosolid[GS409]: ${name} failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    return undefined;
  };

  const gen = async (): Promise<void> => {
    const started = performance.now();
    const cmd = genCommand();
    if (cmd === undefined) return;
    const result = await step(builtin === undefined ? "codegen" : "gen", cmd);
    if (result === undefined) return;
    const ms = performance.now() - started;
    if (builtin === undefined) {
      deps.info(formatDone("go", "codegen", ms, log) + formatBlock(result.output, "info", log));
      return;
    }
    // gosolid gen prints "unchanged <file>" or "wrote <file>".
    const unchanged = /^unchanged /m.test(result.output);
    deps.info(formatDone("go", unchanged ? "gen unchanged" : `gen ${relative(root, genOut)}`, ms, log));
  };

  const stopServer = async (): Promise<void> => {
    const old = server;
    server = undefined;
    if (old !== undefined) await old.stop(STOP_TIMEOUT);
  };

  // The runner never overlaps cycles, so announcing here keeps each
  // "rebuilding" line next to the result of the build it names.
  const cycle = async (): Promise<number> => {
    const file = pendingFile;
    pendingFile = undefined;
    const began = performance.now();
    if (go.external === undefined && !closed) {
      const why = file === undefined ? "" : ` (${relative(root, file)})`;
      deps.info(ran ? `\n${line("○", `rebuilding${why}...`)}` : line("○", `building ${relative(root, binary)}...`));
    }
    await gen();
    if (go.external !== undefined || closed) return 0;
    try {
      mkdirSync(dirname(binary), { recursive: true });
    } catch {
      // go build reports a folder it can't write to.
    }
    await stopStale();
    // A dev binary needs no symbol table or DWARF, and leaving them out
    // makes the link step close to twice as fast. Without gosolid_dev the
    // binary has no dev proxy and fails on GOSOLID_DEV.
    if ((await step("build", { command: "go", args: ["build", devTagsFlag(go), DEV_LDFLAGS, "-o", binary, pkgTarget(go.pkg)], cwd: go.dir })) === undefined) {
      deps.info(line("○", server === undefined ? "waiting for a change to try again" : "the previous server keeps running"));
      return 0;
    }
    if (closed) return 0;
    await stopServer();
    const started = deps.start({
      command: binary,
      args: go.args,
      cwd: go.dir,
      env: { GOSOLID_DEV: options.devUrl, GOSOLID_LOG_FORMAT: "json" },
      pidFile,
    });
    server = started;
    const took = formatMs(performance.now() - began);
    if (ran) {
      deps.info(line("✓", `restarted in ${took}`));
    } else {
      deps.info(line("✓", `ready in ${took}  (server running on ${goTarget(go)})`));
      deps.info(formatEvent("vite", "➜", `proxied via ${options.devUrl}`, log));
    }
    ran = true;
    void started.exited.then((code) => {
      if (server === started) {
        server = undefined;
        deps.error(line("✗", `gosolid[GS410]: server exited with code ${code ?? "null"}, waiting for a change`));
      }
    });
    return 0;
  };

  const trigger = (file?: string): void => {
    pendingFile ??= file;
    runner.trigger();
  };

  const run = async (): Promise<number> => {
    try {
      return await cycle();
    } finally {
      if (!closed) {
        try {
          await options.afterCycle?.();
        } catch {
          // Refreshing what's watched is best effort.
        }
      }
    }
  };

  const runner: CodegenRunner = createCodegenRunner({ command: "go", cwd: go.dir, delay: options.delay ?? 100, run });
  return {
    matches,
    dirs: watch.dirs,
    trigger,
    idle: runner.idle,
    async close() {
      closed = true;
      runner.close();
      await runner.idle();
      await stopServer();
    },
    kill(signal) {
      server?.kill(signal);
    },
  };
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    // The server runs in its own process group, so this reaches anything it started.
    if (process.platform === "win32") child.kill(signal);
    else process.kill(-child.pid, signal);
  } catch {
    // It already exited.
  }
}

type Level = "info" | "warn" | "error";

function forwardLines(stream: NodeJS.ReadableStream | null, render: (line: string) => void): void {
  let buffered = "";
  stream?.setEncoding("utf8");
  stream?.on("data", (chunk: string) => {
    const lines = (buffered + chunk).split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim() !== "") render(line);
    }
  });
}

const env = (cmd: GoCommand): NodeJS.ProcessEnv => ({ ...process.env, ...cmd.env });

/**
 * Runs commands and the Go server as child processes, logging through
 * `log`. A command's output is captured, not printed. The server's output
 * goes line by line to `render`, with the stream it came from, which by
 * default formats it with `formatGoLine` and logs it through `log`.
 */
export function nodeGoDeps(
  log: Pick<GoDevDeps, Level>,
  render?: (line: string, stream: GoStream) => void,
  options: ResolvedLogOptions = resolveLogOptions(),
): GoDevDeps {
  const show =
    render ??
    ((line: string, stream: GoStream) => {
      const out = formatGoLine(line, options, stream);
      if (out !== undefined) log[out.level](out.text);
    });
  return {
    ...log,
    stopStale: (pidFile) => stopRecordedServer(pidFile, STOP_TIMEOUT),
    hasGosolid: () => (process.env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && existsSync(join(dir, process.platform === "win32" ? "gosolid.exe" : "gosolid"))),
    run: (cmd) =>
      new Promise((done, fail) => {
        const child = spawn(cmd.command, cmd.shell === true ? [] : [...cmd.args], { cwd: cmd.cwd, env: env(cmd), shell: cmd.shell === true, stdio: ["ignore", "pipe", "pipe"] });
        let output = "";
        const collect = (chunk: string): void => {
          output += chunk;
        };
        child.stdout.setEncoding("utf8").on("data", collect);
        child.stderr.setEncoding("utf8").on("data", collect);
        child.on("error", fail);
        child.on("close", (code) => done({ code: code ?? 1, output }));
      }),
    start(cmd) {
      const child = spawn(cmd.command, [...cmd.args], { cwd: cmd.cwd, env: env(cmd), detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
      const { pid } = child;
      if (cmd.pidFile !== undefined && pid !== undefined) writePidFile(cmd.pidFile, { pid, binary: cmd.command });
      forwardLines(child.stdout, (line) => show(line, "stdout"));
      forwardLines(child.stderr, (line) => show(line, "stderr"));
      const exited = new Promise<number | null>((done) => {
        child.on("error", (err) => {
          log.error(formatEvent("go", "✗", `gosolid[GS411]: starting the server failed: ${err.message}`, options));
          done(null);
        });
        child.on("exit", (code) => {
          if (cmd.pidFile !== undefined && pid !== undefined) removePidFile(cmd.pidFile, pid);
          done(code);
        });
      });
      return {
        exited,
        kill: (signal) => signalGroup(child, signal),
        async stop(timeout) {
          signalGroup(child, "SIGTERM");
          let timer: ReturnType<typeof setTimeout> | undefined;
          const late = new Promise<void>((done) => {
            timer = setTimeout(() => {
              signalGroup(child, "SIGKILL");
              done();
            }, timeout);
          });
          await Promise.race([exited, late]);
          clearTimeout(timer);
          await exited;
          // Anything the server started that outlived it goes too.
          signalGroup(child, "SIGKILL");
        },
      };
    },
  };
}

/**
 * Wires the Go supervisor into the dev server: it starts once Vite is
 * listening, rebuilds on watched changes, and stops the Go server when Vite
 * closes or the process gets SIGINT or SIGTERM. The Go server's JSON log
 * and the supervisor's own lines print through Vite's logger, without its
 * timestamp, formatted with `log`. `gosolid gen` writes
 * capabilities.gen.d.ts into `generatedDir`, beside routes.gen.d.ts, so it
 * lands in the same place with or without a src/ folder.
 */
export function installGoDev(
  server: ViteDevServer,
  options: ResolvedGoOptions,
  deps?: GoDevDeps,
  log: ResolvedLogOptions = resolveLogOptions(),
  generatedDir = ".gosolid",
): void {
  const root = server.config.root;
  const logger = server.config.logger;
  const used: GoDevDeps =
    deps ??
    nodeGoDeps(
      {
        info: (message) => logger.info(message),
        warn: (message) => logger.warn(message),
        error: (message) => logger.error(message),
      },
      undefined,
      log,
    );
  const http = server.httpServer;
  if (http === null) {
    used.error(formatEvent("go", "✗", "gosolid[GS412]: the go option needs Vite's own HTTP server, so it does nothing in middleware mode", log));
    return;
  }
  let dev: GoDev | undefined;
  let watcher: GoWatcher | undefined;
  let closed = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    // The server is in its own process group, so the terminal's signal didn't reach it.
    dev?.kill("SIGTERM");
    process.off("SIGINT", onSignal).off("SIGTERM", onSignal);
    // Without other listeners, exit the way the signal would have.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  const onExit = (): void => dev?.kill("SIGKILL");

  const begin = async (): Promise<void> => {
    const address = http.address();
    if (address === null || typeof address === "string") return;
    // Codegen, the build and the watcher's go list all use this one answer.
    const go: ResolvedGoOptions = { ...options, goflags: await reportedGoflags(options, used.run) };
    if (closed) return;
    const devUrl = devUrlFor(address);
    const genOut = resolveGenOut(root, go, resolve(root, generatedDir, CAPABILITIES_FILE));
    // Only the package graph's folders are watched, each on its own, rather
    // than handing all of go.dir to Vite's recursive watcher.
    const goWatcher = createGoWatcher({
      goDir: go.dir,
      pkgs: watchedPackages(go),
      tagsFlag: devTagsFlag(go),
      watch: go.watch,
      genOut,
      run: (cmd) => used.run(cmd),
      onChange: (file) => dev?.trigger(file),
    });
    watcher = goWatcher;
    dev = createGoDev({ root, go, devUrl, genOut, log, afterCycle: () => goWatcher.refresh() }, used);
    void goWatcher.refresh();
    // Vite still reports changes to Go files under its own root.
    const changed = (file: string): void => {
      const path = resolve(root, file);
      if (goWatcher.matches(path)) dev?.trigger(path);
    };
    server.watcher.on("add", changed).on("change", changed).on("unlink", changed);
    process.on("SIGINT", onSignal).on("SIGTERM", onSignal).on("exit", onExit);
    if (go.external !== undefined) used.info(formatEvent("go", "○", `proxying to ${go.external}, run it with GOSOLID_DEV=${devUrl}`, log));
    dev.trigger();
  };
  const onListening = (): void => void begin();
  if (http.listening) onListening();
  else http.once("listening", onListening);

  const close = server.close.bind(server);
  server.close = async () => {
    closed = true;
    process.off("SIGINT", onSignal).off("SIGTERM", onSignal).off("exit", onExit);
    http.off("listening", onListening);
    watcher?.close();
    await Promise.all([dev?.close(), close()]);
  };
}
