import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ViteDevServer } from "vite";
import { codegenWatch, createCodegenRunner, type CodegenRunner } from "./dev.js";
import { formatGoLine, formatStep, resolveLogOptions, type ResolvedLogOptions } from "./logger.js";

/** How the dev server builds, runs and restarts the Go server. */
export interface SolidGoGoOptions {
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
   * More files whose changes rebuild the server, as globs or folders
   * relative to `dir`, such as `templates/**\/*.tmpl`. Every `.go` file under
   * `dir` other than tests is always watched.
   */
  readonly watch?: readonly string[];
  /**
   * The URL of a Go server you run yourself, under Delve or `air` for
   * example. The plugin then proxies to it and runs codegen, but doesn't
   * build or start Go. The `SOLIDGO_GO_SERVER` environment variable sets the
   * same thing and wins over this.
   */
  readonly external?: string;
  /**
   * Codegen before each build. `true`, the default, runs `solidgo gen` in
   * `dir`, through `go run` when `solidgo` isn't on the `PATH`. A string is a
   * shell command run from the Vite root instead. `false` turns it off.
   */
  readonly gen?: boolean | string;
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

/** What the supervisor runs commands with. Tests swap in fakes. */
export interface GoDevDeps {
  /** Runs a command to completion and resolves with its exit code. */
  readonly run: (cmd: GoCommand) => Promise<number>;
  /** Starts the Go server. */
  readonly start: (cmd: GoCommand) => GoProcess;
  /** Whether `solidgo` is on the `PATH`. */
  readonly hasSolidgo: () => boolean;
  readonly info: (message: string) => void;
  readonly warn: (message: string) => void;
  readonly error: (message: string) => void;
  /** Reports a step that succeeded, such as `go build`, with what it wrote and how long it took in milliseconds. */
  readonly step?: (name: string, target: string, ms: number) => void;
}

/** The `go` options with every default filled in and paths made absolute. */
export interface ResolvedGoOptions {
  readonly dir: string;
  readonly pkg: string;
  readonly addr: string;
  readonly args: readonly string[];
  readonly watch: readonly string[];
  readonly external: string | undefined;
  readonly gen: boolean | string;
}

/** Fills in the `go` defaults against the Vite root. `SOLIDGO_GO_SERVER` in `env` overrides `external`. */
export function resolveGoOptions(root: string, options: SolidGoGoOptions = {}, env: NodeJS.ProcessEnv = process.env): ResolvedGoOptions {
  const external = env.SOLIDGO_GO_SERVER || options.external;
  return {
    dir: resolve(root, options.dir ?? "."),
    pkg: options.pkg ?? ".",
    addr: options.addr ?? "127.0.0.1:8080",
    args: options.args ?? [],
    watch: options.watch ?? [],
    external: external === undefined || external === "" ? undefined : withScheme(external),
    gen: options.gen ?? true,
  };
}

const withScheme = (target: string): string => (target.includes("://") ? target : `http://${target}`);

/** The URL Vite proxies app requests to: `external`, or the server's `addr`. */
export function goTarget(go: ResolvedGoOptions): string {
  return go.external ?? withScheme(go.addr.startsWith(":") ? `127.0.0.1${go.addr}` : go.addr);
}

/** The `SOLIDGO_DEV` URL for a dev server bound to `address`. */
export function devUrlFor(address: AddressInfo): string {
  const wildcard = address.address === "::" || address.address === "0.0.0.0";
  const host = wildcard ? "127.0.0.1" : address.family === "IPv6" ? `[${address.address}]` : address.address;
  return `http://${host}:${address.port}`;
}

/** The binary the supervisor builds, relative to `dir`. */
export const SERVER_BINARY = join(".solidgo", "tmp", process.platform === "win32" ? "server.exe" : "server");

/** How long the old server gets to exit after SIGTERM before it is killed, in milliseconds. */
export const STOP_TIMEOUT = 5000;

const ignoredDirs = new Set([".git", "node_modules", ".solidgo", "dist"]);

const pkgTarget = (pkg: string): string => {
  const slashed = pkg.split(sep).join("/");
  return slashed === "." || isAbsolute(pkg) || slashed.startsWith("./") || slashed.startsWith("../") ? pkg : `./${slashed}`;
};

/** Settings for `createGoDev`. */
export interface GoDevOptions {
  readonly root: string;
  readonly go: ResolvedGoOptions;
  /** Where the Go server reaches Vite. */
  readonly devUrl: string;
  /** Where `solidgo gen` writes, absolute. */
  readonly genOut: string;
  /** How long to wait for more changes before rebuilding, in milliseconds. Defaults to 100. */
  readonly delay?: number;
}

/** What `createGoDev` returns. */
export interface GoDev {
  /** Whether a change to `file` (absolute) should rebuild. */
  readonly matches: (file: string) => boolean;
  /** The folders to watch. */
  readonly dirs: readonly string[];
  /** Asks for codegen, a build and a restart once changes settle. */
  readonly trigger: () => void;
  /** Resolves once no rebuild is waiting or in progress. */
  readonly idle: () => Promise<void>;
  /** Stops the Go server and cancels a rebuild that hasn't started. */
  readonly close: () => Promise<void>;
  /** Signals the Go server right away. */
  readonly kill: (signal: NodeJS.Signals) => void;
}

/**
 * Keeps a freshly built Go server running beside the dev server. Each
 * trigger runs codegen, builds `.solidgo/tmp/server` and swaps the running
 * server for the new one. A failed build leaves the old server running. With
 * `external` set it only runs codegen.
 */
export function createGoDev(options: GoDevOptions, deps: GoDevDeps): GoDev {
  const { go, root } = options;
  const watch = codegenWatch(go.dir, ["**/*.go", ...go.watch]);
  const matches = (file: string): boolean => {
    const rel = relative(go.dir, file);
    if (file === options.genOut || file.endsWith("_test.go")) return false;
    if (rel.split(sep).some((part) => ignoredDirs.has(part))) return false;
    return watch.matches(file);
  };

  let server: GoProcess | undefined;
  let closed = false;

  const genCommand = (): GoCommand | undefined => {
    if (go.gen === false) return undefined;
    if (typeof go.gen === "string") return { command: go.gen, args: [], cwd: root, shell: true };
    const flags = ["gen", "--pkg", go.pkg, "--out", options.genOut];
    return deps.hasSolidgo()
      ? { command: "solidgo", args: flags, cwd: go.dir }
      : { command: "go", args: ["run", "github.com/lunarhue/solidgo/go/cmd/solidgo", ...flags], cwd: go.dir };
  };

  const step = async (name: string, cmd: GoCommand, target = ""): Promise<boolean> => {
    try {
      const started = performance.now();
      const code = await deps.run(cmd);
      if (code === 0) {
        deps.step?.(name, target, performance.now() - started);
        return true;
      }
      deps.error(`solidgo: ${name} exited with code ${code}.`);
    } catch (error) {
      deps.error(`solidgo: ${name} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return false;
  };

  const stopServer = async (): Promise<void> => {
    const old = server;
    server = undefined;
    if (old !== undefined) await old.stop(STOP_TIMEOUT);
  };

  const cycle = async (): Promise<number> => {
    const gen = genCommand();
    if (gen !== undefined) await step(go.gen === true ? "go gen" : "codegen", gen, go.gen === true ? relative(root, options.genOut) : "");
    if (go.external !== undefined || closed) return 0;
    const binary = join(go.dir, SERVER_BINARY);
    try {
      mkdirSync(dirname(binary), { recursive: true });
    } catch {
      // go build reports a folder it can't write to.
    }
    if (!(await step("go build", { command: "go", args: ["build", "-o", binary, pkgTarget(go.pkg)], cwd: go.dir }, relative(root, binary)))) {
      deps.error(server === undefined ? "solidgo: waiting for a change to try again." : "solidgo: the previous Go server keeps running.");
      return 0;
    }
    if (closed) return 0;
    await stopServer();
    const started = deps.start({
      command: binary,
      args: go.args,
      cwd: go.dir,
      env: { SOLIDGO_DEV: options.devUrl, SOLIDGO_LOG_FORMAT: "json" },
    });
    server = started;
    deps.info(`solidgo: started the Go server, proxied at ${goTarget(go)}`);
    void started.exited.then((code) => {
      if (server === started) {
        server = undefined;
        deps.error(`solidgo: the Go server exited with code ${code ?? "null"}; waiting for a change.`);
      }
    });
    return 0;
  };

  const runner: CodegenRunner = createCodegenRunner({ command: "go", cwd: go.dir, delay: options.delay ?? 100, run: cycle });
  return {
    matches,
    dirs: watch.dirs,
    trigger: runner.trigger,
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
 * `log`. The server's output goes line by line to `render`, which by
 * default formats it with `formatGoLine` and logs it through `log`.
 */
export function nodeGoDeps(log: Pick<GoDevDeps, Level>, render?: (line: string) => void): GoDevDeps {
  const options = resolveLogOptions();
  const show =
    render ??
    ((line: string) => {
      const out = formatGoLine(line, options);
      if (out !== undefined) log[out.level](out.text);
    });
  return {
    ...log,
    hasSolidgo: () => (process.env.PATH ?? "").split(delimiter).some((dir) => dir !== "" && existsSync(join(dir, process.platform === "win32" ? "solidgo.exe" : "solidgo"))),
    run: (cmd) =>
      new Promise((done, fail) => {
        const child = spawn(cmd.command, cmd.shell === true ? [] : [...cmd.args], { cwd: cmd.cwd, env: env(cmd), shell: cmd.shell === true, stdio: "inherit" });
        child.on("error", fail);
        child.on("close", (code) => done(code ?? 1));
      }),
    start(cmd) {
      const child = spawn(cmd.command, [...cmd.args], { cwd: cmd.cwd, env: env(cmd), detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
      forwardLines(child.stdout, show);
      forwardLines(child.stderr, show);
      const exited = new Promise<number | null>((done) => {
        child.on("error", (err) => {
          log.error(`solidgo: starting the Go server failed: ${err.message}`);
          done(null);
        });
        child.on("exit", (code) => done(code));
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
 * and each finished step print through Vite's logger, formatted with `log`.
 */
export function installGoDev(server: ViteDevServer, go: ResolvedGoOptions, deps?: GoDevDeps, log: ResolvedLogOptions = resolveLogOptions()): void {
  const root = server.config.root;
  const logger = server.config.logger;
  const used: GoDevDeps = deps ?? {
    ...nodeGoDeps(
      {
        info: (message) => logger.info(message, { timestamp: true }),
        warn: (message) => logger.warn(message, { timestamp: true }),
        error: (message) => logger.error(message, { timestamp: true }),
      },
      (line) => {
        const out = formatGoLine(line, log);
        if (out !== undefined) logger[out.level](out.text);
      },
    ),
    step: (name, target, ms) => logger.info(formatStep(name, target, ms, log)),
  };
  const http = server.httpServer;
  if (http === null) {
    used.error("solidgo: the go option needs Vite's own HTTP server; it does nothing in middleware mode.");
    return;
  }
  let dev: GoDev | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    // The server is in its own process group, so the terminal's signal didn't reach it.
    dev?.kill("SIGTERM");
    process.off("SIGINT", onSignal).off("SIGTERM", onSignal);
    // Without other listeners, exit the way the signal would have.
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  const onExit = (): void => dev?.kill("SIGKILL");

  const begin = (): void => {
    const address = http.address();
    if (address === null || typeof address === "string") return;
    const devUrl = devUrlFor(address);
    dev = createGoDev({ root, go, devUrl, genOut: resolve(root, "src/capabilities.gen.ts") }, used);
    server.watcher.add([...dev.dirs]);
    const changed = (file: string): void => {
      if (dev?.matches(resolve(root, file)) === true) dev.trigger();
    };
    server.watcher.on("add", changed).on("change", changed).on("unlink", changed);
    process.on("SIGINT", onSignal).on("SIGTERM", onSignal).on("exit", onExit);
    if (go.external !== undefined) used.info(`solidgo: proxying to the Go server at ${go.external}; run it with SOLIDGO_DEV=${devUrl}`);
    dev.trigger();
  };
  if (http.listening) begin();
  else http.once("listening", begin);

  const close = server.close.bind(server);
  server.close = async () => {
    process.off("SIGINT", onSignal).off("SIGTERM", onSignal).off("exit", onExit);
    http.off("listening", begin);
    await Promise.all([dev?.close(), close()]);
  };
}
