import type { LogErrorOptions, Logger, LogOptions } from "vite";

/**
 * How much timing detail a request line shows. `render` shows the render
 * time, or the data time on `/_data`. `summary` adds compile, shell and
 * middleware. `detailed` shows every middleware and loader. `off` shows the
 * status and total time only.
 */
export type LogTimings = "render" | "summary" | "detailed" | "off";

/** What the dev server prints for the Go server's requests. */
export interface SolidGoLogOptions {
  /** Timing detail on request lines. Defaults to `summary`. `SOLIDGO_LOG_TIMINGS` wins over it. */
  readonly timings?: LogTimings;
  /** Prints static asset and Vite module requests, hidden by default. */
  readonly assets?: boolean;
}

/** The log options with every default filled in. */
export interface ResolvedLogOptions {
  readonly timings: LogTimings;
  readonly assets: boolean;
  /** Whether to write ANSI colors. */
  readonly color: boolean;
}

const timingModes = new Set<string>(["render", "summary", "detailed", "off"]);
const isTimings = (value: string | undefined): value is LogTimings => value !== undefined && timingModes.has(value);

/**
 * Fills in the log defaults. `SOLIDGO_LOG_TIMINGS` in `env` overrides
 * `timings`, and color is on for a terminal unless `NO_COLOR` is set.
 */
export function resolveLogOptions(
  options: SolidGoLogOptions = {},
  env: NodeJS.ProcessEnv = process.env,
  tty: boolean = process.stdout.isTTY,
): ResolvedLogOptions {
  const fromEnv = env.SOLIDGO_LOG_TIMINGS;
  return {
    timings: isTimings(fromEnv) ? fromEnv : (options.timings ?? "summary"),
    assets: options.assets ?? false,
    // isTTY is undefined, not false, on a pipe.
    color: tty ? (env.NO_COLOR ?? "") === "" : false,
  };
}

/** Request paths that are static assets or Vite's own modules. */
export const ASSET_PREFIXES: readonly string[] = ["/_client/", "/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/"];

const paint =
  (code: number) =>
  (on: boolean, text: string): string =>
    on && text !== "" ? `\u001B[${code}m${text}\u001B[0m` : text;
const bold = paint(1);
const dim = paint(2);
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const cyan = paint(36);

/** Formats milliseconds the way the Go dev log does: whole milliseconds below a second, tenths of a second above. */
export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

/** A finished step, such as `✓ go build .solidgo/tmp/server in 412ms`. */
export function formatStep(name: string, target: string, ms: number, options: Pick<ResolvedLogOptions, "color">): string {
  return ["  " + green(options.color, "✓"), bold(options.color, name), target, `in ${formatMs(ms)}`].filter((part) => part !== "").join(" ");
}

type Fields = ReadonlyMap<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));
const num = (value: unknown): number => (typeof value === "number" ? value : 0);
const records = (value: unknown): Fields[] =>
  Array.isArray(value)
    ? value.filter((item): item is object => typeof item === "object" && item !== null).map((item) => new Map(Object.entries(item)))
    : [];

/** What stopped the request at this middleware, or undefined if it let the request through. */
function stopPart(step: Fields): string | undefined {
  const name = str(step.get("name"));
  switch (step.get("outcome")) {
    case "redirect":
      return `${name}: -> ${str(step.get("location"))}`;
    case "status":
      return `${name}: ${num(step.get("status"))}`;
    case "error":
      return `${name}: error`;
    default:
      return undefined;
  }
}

/** The parts in parentheses after a request line. Go's devlog.go formats the same way; keep the two in step. */
function timingParts(mode: LogTimings, fields: Fields): string[] {
  if (mode === "off") return [];
  const steps = records(fields.get("middleware"));
  const last = steps.at(-1);
  const stop = last === undefined ? undefined : stopPart(last);
  const isData = fields.get("kind") === "data";
  const data = num(fields.get("data_ms"));
  const render = num(fields.get("render_ms"));
  const main = isData ? (data > 0 ? [`data: ${formatMs(data)}`] : []) : render > 0 ? [`render: ${formatMs(render)}`] : [];
  if (mode === "render") return stop === undefined ? main : [stop];

  const parts: string[] = [];
  const compile = num(fields.get("compile_ms"));
  if (compile > 0) parts.push(`compile: ${formatMs(compile)}`);
  if (mode === "detailed") {
    for (const step of steps) parts.push(stopPart(step) ?? `${str(step.get("name"))}: ${formatMs(num(step.get("ms")))}`);
  } else if (stop !== undefined) {
    parts.push(stop);
  } else if (steps.length === 1) {
    parts.push(`${str(steps[0]?.get("name"))}: ${formatMs(num(fields.get("middleware_ms")))}`);
  } else if (steps.length > 1) {
    parts.push(`middleware: ${formatMs(num(fields.get("middleware_ms")))}`);
  }
  const shell = num(fields.get("shell_ms"));
  if (shell > 0) parts.push(`shell: ${formatMs(shell)}`);
  if (mode === "detailed") {
    for (const loader of records(fields.get("loaders"))) {
      const name = str(loader.get("key") ?? loader.get("capability"));
      const code = loader.get("code");
      parts.push(code === undefined ? `${name}: ${formatMs(num(loader.get("ms")))}` : `${name}: ${str(code)}`);
    }
  }
  return [...parts, ...main];
}

const isAsset = (fields: Fields): boolean => {
  const path = str(fields.get("path"));
  return fields.get("kind") === "asset" || ASSET_PREFIXES.some((prefix) => path.startsWith(prefix));
};

/**
 * Formats a Go request record (`msg` "request") as a line such as
 * `GET  /machines/m1 200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)`.
 * Returns undefined for an asset request when assets are hidden.
 */
export function formatRequest(fields: Fields, options: ResolvedLogOptions): string | undefined {
  if (!options.assets && isAsset(fields)) return undefined;
  const status = num(fields.get("status"));
  const color = status >= 500 ? red : status >= 400 ? yellow : status >= 300 ? cyan : green;
  const label = fields.get("kind") === "data" ? "DATA" : str(fields.get("method"));
  const parts = timingParts(options.timings, fields);
  if (fields.get("aborted") === true) parts.push("aborted");
  const line = `  ${bold(options.color, label.padEnd(4))} ${str(fields.get("path"))} ${color(options.color, String(status))} in ${formatMs(num(fields.get("total_ms")))}`;
  return parts.length === 0 ? line : `${line} ${dim(options.color, `(${parts.join(", ")})`)}`;
}

/** A Go log line ready for the Vite logger. */
export interface GoLogLine {
  readonly level: "info" | "warn" | "error";
  readonly text: string;
}

const levels: Record<string, GoLogLine["level"]> = { ERROR: "error", WARN: "warn" };
const quote = (value: string): string => (value === "" || /[\s="]/.test(value) ? JSON.stringify(value) : value);

/**
 * Formats a line the Go server wrote. A JSON `slog` record becomes a
 * request line, a `✓ ssr ready` line, or its message and key=value pairs.
 * Any other line, such as a panic or a compiler error, passes through as it
 * is. Returns undefined for a request the options hide.
 */
export function formatGoLine(line: string, options: ResolvedLogOptions): GoLogLine | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return { level: "info", text: line };
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return { level: "info", text: line };
  const fields = new Map<string, unknown>(Object.entries(entry));
  const lvl = str(fields.get("level"));
  const level = levels[lvl] ?? "info";
  const msg = str(fields.get("msg"));
  if (msg === "request" && typeof fields.get("kind") === "string") {
    const text = formatRequest(fields, options);
    return text === undefined ? undefined : { level, text };
  }
  if (msg === "ssr ready") {
    return { level, text: formatStep("ssr ready", `${num(fields.get("routes"))} routes`, num(fields.get("ms")), options) };
  }
  const attrs = [...fields]
    .filter(([key]) => key !== "time" && key !== "level" && key !== "msg")
    .map(([key, value]) => dim(options.color, `${key}=${typeof value === "string" ? quote(value) : JSON.stringify(value)}`));
  const mark = level === "error" ? red(options.color, "⨯") : level === "warn" ? yellow(options.color, "⚠") : " ";
  return { level, text: [`  ${mark}`, msg, ...attrs].filter((part) => part !== "").join(" ") };
}

/**
 * Whether Vite's message is chatter the plugin hides: the module runner's
 * `(ssr) connected.`, which the plugin's own route loading triggers.
 */
export const isNoise = (msg: string, options?: LogOptions): boolean => options?.environment !== undefined && msg === "connected.";

/** Wraps a Vite logger so it drops the messages `isNoise` matches. */
export function createSolidGoLogger(base: Logger): Logger {
  return {
    get hasWarned() {
      return base.hasWarned;
    },
    set hasWarned(value: boolean) {
      base.hasWarned = value;
    },
    info: (msg: string, options?: LogOptions) => {
      if (!isNoise(msg, options)) base.info(msg, options);
    },
    warn: (msg: string, options?: LogOptions) => base.warn(msg, options),
    warnOnce: (msg: string, options?: LogOptions) => base.warnOnce(msg, options),
    error: (msg: string, options?: LogErrorOptions) => base.error(msg, options),
    clearScreen: (type) => base.clearScreen(type),
    hasErrorLogged: (error) => base.hasErrorLogged(error),
  };
}
