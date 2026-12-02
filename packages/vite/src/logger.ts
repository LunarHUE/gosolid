import type { LogErrorOptions, Logger, LogOptions, LogType } from "vite";

/**
 * How much timing detail a request line shows. `render` shows the render
 * time, or the data time on `/_data`. `summary` adds compile, shell and
 * middleware. `detailed` shows every middleware and loader. `off` shows the
 * status and total time only.
 */
export type LogTimings = "render" | "summary" | "detailed" | "off";

/** What the dev server prints for the Go server's requests. */
export interface GoSolidLogOptions {
  /** Timing detail on request lines. Defaults to `summary`. `GOSOLID_LOG_TIMINGS` wins over it. */
  readonly timings?: LogTimings;
  /** Prints static asset and Vite module requests, hidden by default. */
  readonly assets?: boolean;
  /**
   * Prints the browser's console in the terminal during `vite` dev. `true`,
   * the default, forwards `console.log`, `info`, `warn` and `error` and
   * uncaught errors. `"errors"` forwards warnings and errors only. `false`
   * turns it off. Builds never include it.
   */
  readonly browser?: boolean | "errors";
}

/** The log options with every default filled in. */
export interface ResolvedLogOptions {
  readonly timings: LogTimings;
  readonly assets: boolean;
  readonly browser: boolean | "errors";
  /** Whether to write ANSI colors. */
  readonly color: boolean;
}

const timingModes = new Set<string>(["render", "summary", "detailed", "off"]);
const isTimings = (value: string | undefined): value is LogTimings => value !== undefined && timingModes.has(value);

/**
 * Fills in the log defaults. `GOSOLID_LOG_TIMINGS` in `env` overrides
 * `timings`, and color is on for a terminal unless `NO_COLOR` is set.
 */
export function resolveLogOptions(
  options: GoSolidLogOptions = {},
  env: NodeJS.ProcessEnv = process.env,
  tty: boolean = process.stdout.isTTY,
): ResolvedLogOptions {
  const fromEnv = env.GOSOLID_LOG_TIMINGS;
  return {
    timings: isTimings(fromEnv) ? fromEnv : (options.timings ?? "summary"),
    assets: options.assets ?? false,
    browser: options.browser ?? true,
    // isTTY is undefined, not false, on a pipe.
    color: tty ? (env.NO_COLOR ?? "") === "" : false,
  };
}

/** Request paths that are static assets or Vite's own modules. */
export const ASSET_PREFIXES: readonly string[] = ["/_client/", "/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/"];

type Paint = (on: boolean, text: string) => string;
const paint =
  (code: number): Paint =>
  (on, text) =>
    on && text !== "" ? `\u001B[${code}m${text}\u001B[0m` : text;
const bold = paint(1);
const dim = paint(2);
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const blue = paint(34);
const magenta = paint(35);
const cyan = paint(36);

/** Formats milliseconds the way the Go dev log does: whole milliseconds below a second, tenths of a second above. */
export function formatMs(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

/** Where a dev log line comes from. Each gets a 4-character badge in its own color. */
export type LogSource = "vite" | "go" | "ssr" | "http" | "web";

const sourceColors: Record<LogSource, Paint> = { vite: cyan, go: blue, ssr: magenta, http: green, web: yellow };

/** The start of every dev log line: two spaces, the source badge padded to 4, two spaces. `tint` overrides the source's color. */
export function badge(source: LogSource, color: boolean, tint: Paint = sourceColors[source]): string {
  return `  ${tint(color, source)}${" ".repeat(4 - source.length)}  `;
}

/** A status mark: `✓` done, `○` in progress, `✗` failed, `↻` reloaded, `➜` endpoint. */
export type LogMark = "✓" | "○" | "✗" | "↻" | "➜";

const markColors: Record<LogMark, Paint> = { "✓": green, "○": dim, "✗": red, "↻": cyan, "➜": cyan };

/** A lifecycle line such as `  go    ✓ ready in 2.1s`. A `✗` line is red all through, since it reports a failure. */
export function formatEvent(source: LogSource, mark: LogMark, text: string, options: Pick<ResolvedLogOptions, "color">): string {
  return `${badge(source, options.color)}${markColors[mark](options.color, mark)} ${mark === "✗" ? red(options.color, text) : text}`;
}

/** Whether a block of command output is an error's, with a red gutter, or plain output, with a dim one. */
export type BlockTone = "error" | "info";

/** The column the gutter sits in: under the mark of a lifecycle line. */
const GUTTER_INDENT = " ".repeat(8);

const gutter = (tone: BlockTone, color: boolean): string => (tone === "error" ? red : dim)(color, "│");

/** Expands leading tabs, as in a Go stack trace, so lines line up after the gutter whatever the terminal's tab stops. */
const expandTabs = (line: string): string => line.replace(/^\t+/, (tabs) => "    ".repeat(tabs.length));

/**
 * Formats a command's output to go under a lifecycle line, such as a failed
 * `go build`: each line after a newline, indented to the mark column with a
 * `│` gutter, red for errors and dim otherwise. The text itself is left as
 * it is, so `file:line:col` stays whole and terminals can link it. Returns
 * "" for output that is only whitespace.
 */
export function formatBlock(output: string, tone: BlockTone, options: Pick<ResolvedLogOptions, "color">): string {
  const lines = output.replaceAll("\r\n", "\n").trimEnd().split("\n");
  while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
  if (lines.length === 0) return "";
  const bar = gutter(tone, options.color);
  return lines.map((line) => `\n${GUTTER_INDENT}${bar}${line === "" ? "" : ` ${expandTabs(line)}`}`).join("");
}

/** A finished step with its duration, such as `  go    ✓ gen unchanged in 18ms`. */
export function formatDone(source: LogSource, text: string, ms: number, options: Pick<ResolvedLogOptions, "color">): string {
  return formatEvent(source, "✓", `${text} in ${formatMs(ms)}`, options);
}

/** The level column of a log line: `LOG` stands in for `INFO` on JS console output. */
function levelLabel(level: string, color: boolean): string {
  const tint = level === "ERROR" ? red : level === "WARN" ? yellow : dim;
  return `${tint(color, level)}${" ".repeat(Math.max(1, 6 - level.length))}`;
}

/** A log record line: badge, level, message and dimmed `k=v` pairs. */
function formatRecord(source: LogSource, level: string, msg: string, attrs: readonly string[], color: boolean): string {
  const kv = attrs.length === 0 ? "" : `  ${dim(color, attrs.join(" "))}`;
  return `${badge(source, color)}${levelLabel(level, color)}${msg}${kv}`.trimEnd();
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
 * `  http  GET   /machines/m1   200 in 814ms (compile: 1ms, shell: 9ms, render: 812ms)`.
 * The badge and status are green for 2xx, yellow for 3xx and 4xx, red for
 * 5xx. Returns undefined for an asset request when assets are hidden.
 */
export function formatRequest(fields: Fields, options: ResolvedLogOptions): string | undefined {
  if (!options.assets && isAsset(fields)) return undefined;
  const status = num(fields.get("status"));
  const tint = status >= 500 ? red : status >= 300 ? yellow : green;
  const label = fields.get("kind") === "data" ? "DATA" : str(fields.get("method"));
  const parts = timingParts(options.timings, fields);
  if (fields.get("aborted") === true) parts.push("aborted");
  const line =
    `${badge("http", options.color, tint)}${bold(options.color, label)}${" ".repeat(Math.max(1, 6 - label.length))}` +
    `${str(fields.get("path")).padEnd(14)} ${tint(options.color, String(status))} in ${formatMs(num(fields.get("total_ms"))).padEnd(5)}`;
  return parts.length === 0 ? line.trimEnd() : `${line} ${dim(options.color, `(${parts.join(", ")})`)}`;
}

/** Which of the Go server's streams a line came from. */
export type GoStream = "stdout" | "stderr";

/** A Go log line ready for the Vite logger. */
export interface GoLogLine {
  readonly level: "info" | "warn" | "error";
  readonly text: string;
}

const levels: Record<string, GoLogLine["level"]> = { ERROR: "error", WARN: "warn" };
const quote = (value: string): string => (value === "" || /[\s="]/.test(value) ? JSON.stringify(value) : value);
/** Turns `INFO+2` or `WARN-4` into its base level name. */
const baseLevel = (level: string): string => /^[A-Z]+/.exec(level)?.[0] ?? "INFO";

/** The message slog records for JS `console.*` output, with the text in `message`. */
const JS_CONSOLE = "js console";

/**
 * Go's default `log` format, which `slog` uses before anything calls
 * `slog.SetDefault`: `2026/12/01 05:06:42 INFO listening addr=:8080`.
 */
const goTextLine = /^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)? (?:(DEBUG|INFO|WARN|ERROR)(?:[+-]\d+)? )?(.*)$/;

function formatTextLine(line: string, color: boolean): GoLogLine | undefined {
  const match = goTextLine.exec(line);
  if (match === null) return undefined;
  const [, lvl, rest = ""] = match;
  const level = lvl ?? "LOG";
  // The first ` key=` starts the attributes; slog writes them after the message.
  const split = rest.search(/ [^\s="]+=/);
  const msg = split === -1 ? rest : rest.slice(0, split);
  const attrs = split === -1 ? [] : [rest.slice(split + 1)];
  return { level: levels[level] ?? "info", text: formatRecord("go", level, msg, attrs, color) };
}

/**
 * Any other line from the server, such as a panic, a stack frame or a
 * `listen tcp: bind: address already in use` before the logger is set up:
 * the `go` badge and a gutter, red and logged as an error on stderr, dim on
 * stdout. The text is left as it is apart from leading tabs.
 */
function formatPlainLine(line: string, stream: GoStream, color: boolean): GoLogLine {
  const tone: BlockTone = stream === "stderr" ? "error" : "info";
  return { level: stream === "stderr" ? "error" : "info", text: `${badge("go", color)}${gutter(tone, color)} ${expandTabs(line.trimEnd())}` };
}

/**
 * Formats a line the Go server wrote. A JSON `slog` record becomes an
 * `http` request line, an `ssr ✓ ready` line, an `ssr` line for JS console
 * output (records with `source` "ssr"), or a `go` line with its level,
 * message and key=value pairs. Go's plain `log` format gets the `go` badge
 * too. Any other line, such as a panic or a compiler error, gets the `go`
 * badge and a `│` gutter, red on `stream` stderr. Returns undefined for a
 * request the options hide.
 */
export function formatGoLine(line: string, options: ResolvedLogOptions, stream: GoStream = "stdout"): GoLogLine | undefined {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return formatTextLine(line, options.color) ?? formatPlainLine(line, stream, options.color);
  }
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return formatPlainLine(line, stream, options.color);
  const fields = new Map<string, unknown>(Object.entries(entry));
  const lvl = baseLevel(str(fields.get("level")));
  const level = levels[lvl] ?? "info";
  const msg = str(fields.get("msg"));
  if (msg === "request" && typeof fields.get("kind") === "string") {
    const text = formatRequest(fields, options);
    return text === undefined ? undefined : { level, text };
  }
  if (msg === "ssr ready") {
    return { level, text: formatDone("ssr", `ready ${num(fields.get("routes"))} routes`, num(fields.get("ms")), options) };
  }
  const ssr = fields.get("source") === "ssr";
  const fromConsole = ssr && msg === JS_CONSOLE;
  const skip = new Set(["time", "level", "msg", ...(ssr ? ["source"] : []), ...(fromConsole ? ["message"] : [])]);
  const attrs = [...fields].filter(([key]) => !skip.has(key)).map(([key, value]) => `${key}=${typeof value === "string" ? quote(value) : JSON.stringify(value)}`);
  const label = ssr && lvl === "INFO" ? "LOG" : lvl;
  return { level, text: formatRecord(ssr ? "ssr" : "go", label, fromConsole ? str(fields.get("message")) : msg, attrs, options.color) };
}

/** The console levels the browser forwards. */
export type BrowserLogLevel = "log" | "info" | "warn" | "error";

/** What the dev console module sends over the HMR socket. */
export interface BrowserLogPayload {
  readonly level: BrowserLogLevel;
  readonly message: string;
}

const browserLevels: Record<BrowserLogLevel, GoLogLine["level"]> = { log: "info", info: "info", warn: "warn", error: "error" };
const isBrowserLevel = (value: unknown): value is BrowserLogLevel => typeof value === "string" && Object.hasOwn(browserLevels, value);

/** The longest browser message printed, in characters. The rest is cut. */
export const BROWSER_LOG_LIMIT = 8000;

/**
 * Formats a browser console message as `  web   WARN  hydration mismatch`.
 * Lines after the first, such as a stack, are indented under the message.
 * Returns undefined for a malformed payload, or one `options.browser`
 * doesn't forward.
 */
export function formatBrowserLog(payload: unknown, options: Pick<ResolvedLogOptions, "browser" | "color">): GoLogLine | undefined {
  if (options.browser === false || typeof payload !== "object" || payload === null) return undefined;
  const level = "level" in payload ? payload.level : undefined;
  const message = "message" in payload ? payload.message : undefined;
  if (!isBrowserLevel(level) || typeof message !== "string") return undefined;
  if (options.browser === "errors" && browserLevels[level] === "info") return undefined;
  const cut = message.length > BROWSER_LOG_LIMIT ? `${message.slice(0, BROWSER_LOG_LIMIT)}…` : message;
  const text = cut.trimEnd().replaceAll("\r\n", "\n").replaceAll("\n", `\n${" ".repeat(14)}`);
  return { level: browserLevels[level], text: formatRecord("web", level.toUpperCase(), text, [], options.color) };
}

/**
 * Whether Vite's message is chatter the plugin hides: the module runner's
 * `(ssr) connected.`, which the plugin's own route loading triggers.
 */
export const isNoise = (msg: string, options?: LogOptions): boolean => options?.environment !== undefined && msg === "connected.";

// eslint-disable-next-line no-control-regex
const ansi = /\u001B\[[\d;]*m/g;
const stripAnsi = (text: string): string => text.replace(ansi, "");
const files = (list: string): string => list.replace(/(^|, )\//g, "$1");

/**
 * Restyles a Vite message to match the dev log, or returns undefined to
 * leave it as it is. The startup banner becomes `  vite  ✓ ready in 567ms`,
 * HMR updates and reloads get a `↻` line, and any other timestamped message
 * trades Vite's clock and `[vite]` tag for the `vite` badge.
 */
export function formatViteMessage(type: LogType, msg: string, options: LogOptions | undefined, log: Pick<ResolvedLogOptions, "color">): string | undefined {
  const plain = stripAnsi(msg);
  const ready = /^\s*VITE v\S+.*?ready in (\d+) ms\s*$/s.exec(plain);
  if (type === "info" && ready !== null) return `\n${formatDone("vite", "ready", Number(ready[1]), log)}`;
  if (options?.timestamp !== true || plain.includes("\n")) return undefined;
  const reload = /^(hmr update|hmr invalidate|page reload) (.*)$/.exec(plain);
  if (type === "info" && reload !== null) {
    const [, kind = "", rest = ""] = reload;
    const verb = kind === "page reload" ? "reload" : kind === "hmr update" ? "hmr " : "invalidate";
    return formatEvent("vite", "↻", `${verb} ${dim(log.color, files(rest))}`, log);
  }
  if (type === "info") return `${badge("vite", log.color)}${msg}`;
  return formatRecord("vite", type === "warn" ? "WARN" : "ERROR", msg, [], log.color);
}

/**
 * Wraps a Vite logger so it drops the messages `isNoise` matches and
 * restyles the ones `formatViteMessage` knows to match the dev log.
 */
export function createGoSolidLogger(base: Logger, log: Pick<ResolvedLogOptions, "color"> = resolveLogOptions()): Logger {
  const restyle = (type: LogType, msg: string, options?: LogOptions): [string, LogOptions | undefined] => {
    const text = formatViteMessage(type, msg, options, log);
    return text === undefined ? [msg, options] : [text, { ...options, timestamp: false }];
  };
  return {
    get hasWarned() {
      return base.hasWarned;
    },
    set hasWarned(value: boolean) {
      base.hasWarned = value;
    },
    info: (msg: string, options?: LogOptions) => {
      if (!isNoise(msg, options)) base.info(...restyle("info", msg, options));
    },
    warn: (msg: string, options?: LogOptions) => base.warn(...restyle("warn", msg, options)),
    warnOnce: (msg: string, options?: LogOptions) => base.warnOnce(...restyle("warn", msg, options)),
    error: (msg: string, options?: LogErrorOptions) => {
      const [text, rest] = restyle("error", msg, options);
      base.error(text, { ...options, ...rest });
    },
    clearScreen: (type) => base.clearScreen(type),
    hasErrorLogged: (error) => base.hasErrorLogged(error),
  };
}
