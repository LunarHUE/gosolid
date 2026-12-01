// Reads a `/_data` response body as NDJSON frames. Network chunks split lines
// and multi-byte characters anywhere, so bytes go through a streaming
// TextDecoder and a line is parsed only once its newline arrives.
//
// Like history.ts, the module type-checks without the DOM lib: a
// `ReadableStream` fits ByteStream, and AbortSignalLike falls back to the
// parts of a signal the reader uses.
import type { DataErrorCode, DataStreamFrame, JsonValue, MiddlewareContextValue } from "./index.js";

/** The parts of a `ReadableStream<Uint8Array>` the reader uses. */
export interface ByteStream {
  getReader(): ByteStreamReader;
}

/** The parts of a stream reader the NDJSON reader uses. */
export interface ByteStreamReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>;
  cancel(reason?: unknown): Promise<void>;
}

/** The parts of an `AbortSignal` the reader uses. */
export interface AbortSignalParts {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/**
 * The global `AbortSignal` where the DOM lib or `@types/node` declares one,
 * and AbortSignalParts elsewhere. Naming the real type keeps a fetch init that
 * carries it assignable to `RequestInit`, so the global `fetch` fits DataClientOptions.
 */
export type AbortSignalLike = typeof globalThis extends {
  readonly AbortSignal: { readonly prototype: infer Signal extends AbortSignalParts };
}
  ? Signal
  : AbortSignalParts;

/** The server sent a line that isn't a valid `/_data` frame. */
export class DataStreamError extends Error {
  override readonly name = "DataStreamError";
  /** The offending line, as received. */
  readonly line: string;

  constructor(message: string, line: string) {
    super(message);
    this.line = line;
  }
}

const errorCodes: readonly string[] = ["not_found", "loader_failed", "timeout", "forbidden", "bad_path"] satisfies DataErrorCode[];

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isErrorCode(value: unknown): value is DataErrorCode {
  return typeof value === "string" && errorCodes.includes(value);
}

function isStringMap(value: unknown): value is Readonly<Record<string, string>> {
  return isFields(value) && Object.values(value).every((entry) => typeof entry === "string");
}

// One leading slash, no control characters: `//evil.com` and `/\evil.com` fail.
const sameOriginPath = /^\/(?![/\\])\P{Cc}*$/u;

/** Checks one parsed line against the contract. Returns the frame, or a reason it isn't one. */
function toFrame(value: unknown): DataStreamFrame | string {
  if (!isFields(value)) return "frame is not an object";
  const allow = (...keys: string[]): string | undefined => {
    const extra = Object.keys(value).find((key) => key !== "type" && !keys.includes(key));
    return extra === undefined ? undefined : `unknown field "${extra}"`;
  };
  switch (value.type) {
    case "match": {
      const { buildId, route, params } = value;
      if (typeof buildId !== "string" || typeof route !== "string" || !isStringMap(params)) return "bad match frame";
      return allow("buildId", "route", "params") ?? { type: "match", buildId, route, params };
    }
    case "context": {
      const { context } = value;
      if (!isFields(context)) return "bad context frame";
      // JSON.parse produced it, so each value is a JSON value.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      return allow("context") ?? { type: "context", context: context as MiddlewareContextValue };
    }
    case "data": {
      const { key, ok } = value;
      if (typeof key !== "string") return "bad data frame";
      if (ok === true && "data" in value) {
        // JSON.parse produced it, so it is a JSON value.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        const data = value.data as JsonValue;
        return allow("key", "ok", "data") ?? { type: "data", key, ok, data };
      }
      const { error } = value;
      if (ok !== false || !isFields(error) || !isErrorCode(error.code)) return "bad data frame";
      const { code, message } = error;
      if (message !== undefined && typeof message !== "string") return "bad data frame";
      if (Object.keys(error).some((field) => field !== "code" && field !== "message")) return "bad data error";
      return allow("key", "ok", "error") ?? { type: "data", key, ok, error: message === undefined ? { code } : { code, message } };
    }
    case "done":
      return allow() ?? { type: "done" };
    case "redirect": {
      const { location } = value;
      if (typeof location !== "string" || !sameOriginPath.test(location)) return "bad redirect location";
      return allow("location") ?? { type: "redirect", location };
    }
    case "status": {
      const { status } = value;
      if (typeof status !== "number" || !Number.isInteger(status) || status < 400 || status > 599) return "bad status";
      return allow("status") ?? { type: "status", status };
    }
    default:
      return "unknown frame type";
  }
}

/** Parses one NDJSON line. Throws DataStreamError if it isn't a valid frame. */
export function parseFrame(line: string): DataStreamFrame {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    throw new DataStreamError("invalid JSON", line);
  }
  const frame = toFrame(value);
  if (typeof frame === "string") throw new DataStreamError(frame, line);
  return frame;
}

// Frames the server sends last. After one, only EOF should follow.
function isLast(frame: DataStreamFrame): boolean {
  return frame.type === "done" || frame.type === "redirect" || frame.type === "status";
}

/**
 * Yields each frame of an NDJSON byte stream as soon as its line is complete.
 * Accepts `\n` and `\r\n`, skips blank lines and parses a last line that has no
 * newline. A malformed line throws DataStreamError. Aborting `signal` cancels
 * the stream and throws the signal's reason.
 *
 * A caller that stops right after a `done`, `redirect` or `status` frame
 * leaves the stream to finish on its own: the reader reads on to EOF in the
 * background instead of cancelling it, because Chromium reports a cancelled
 * fetch body as `net::ERR_ABORTED` even when the server had already finished.
 * Aborting `signal` still cancels it. Stopping anywhere else cancels at once.
 */
export async function* readNDJSON(stream: ByteStream, signal?: AbortSignalLike): AsyncGenerator<DataStreamFrame> {
  const reader = stream.getReader();
  const cancel = (): void => {
    reader.cancel(signal?.reason).catch(() => {});
  };
  signal?.addEventListener("abort", cancel);
  const detach = (): void => {
    signal?.removeEventListener("abort", cancel);
  };
  const decoder = new TextDecoder();
  let buffer = "";
  let eof = false;
  // True while suspended at the yield of a last frame.
  let atLast = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      eof = done;
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? "");
      if (signal?.aborted) throw signal.reason;
      for (const line of lines) {
        // Checked per line: the consumer may abort while this generator waits at a yield.
        if (signal?.aborted) throw signal.reason;
        const text = line.endsWith("\r") ? line.slice(0, -1) : line;
        if (text.trim() === "") continue;
        const frame = parseFrame(text);
        atLast = isLast(frame);
        yield frame;
        atLast = false;
      }
      if (done) return;
    }
  } finally {
    if (eof) {
      detach();
    } else if (atLast && signal?.aborted !== true) {
      void drain(reader).finally(detach);
    } else {
      detach();
      // Stops the body when the caller breaks out early or a line fails.
      cancel();
    }
  }
}

// Reads to EOF and drops the bytes. A read that fails, such as after a
// cancel, ends it.
async function drain(reader: ByteStreamReader): Promise<void> {
  try {
    while (!(await reader.read()).done) {
      // Nothing to keep: the caller already has its last frame.
    }
  } catch {
    // The stream errored or was cancelled. Either way it's over.
  }
}
