import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DataStreamError, parseFrame, readNDJSON } from "./ndjson.js";
import type { DataStreamFrame } from "./index.js";

const contractDir = new URL("../../../contract/", import.meta.url);
const encoder = new TextEncoder();

function streamOf(chunks: readonly Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

/** Splits `text` into one chunk per byte, so every line and character is cut. */
function byteChunks(text: string): Uint8Array[] {
  return Array.from(encoder.encode(text), (byte) => Uint8Array.of(byte));
}

async function collect(
  stream: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): Promise<DataStreamFrame[]> {
  const frames: DataStreamFrame[] = [];
  for await (const frame of readNDJSON(stream, signal)) frames.push(frame);
  return frames;
}

describe("readNDJSON", () => {
  it("reads every contract fixture split into single bytes", async () => {
    const fixtures = readdirSync(contractDir).filter((file) =>
      file.endsWith(".ndjson"),
    );
    expect(fixtures.length).toBeGreaterThan(0);
    for (const file of fixtures) {
      const text = readFileSync(new URL(file, contractDir), "utf8");
      const expected = text
        .split("\n")
        .filter((line) => line !== "")
        .map((line): unknown => JSON.parse(line));
      expect(await collect(streamOf(byteChunks(text)))).toEqual(expected);
    }
  });

  it("decodes multi-byte characters split across chunks", async () => {
    const line = `${JSON.stringify({ type: "data", key: "k", ok: true, data: "Zürich ✓ 🚀" })}\n`;
    const frames = await collect(streamOf(byteChunks(line)));
    expect(frames).toEqual([
      { type: "data", key: "k", ok: true, data: "Zürich ✓ 🚀" },
    ]);
  });

  it("accepts CRLF, skips blank lines and reads a last line without a newline", async () => {
    const text =
      '\r\n{"type":"match","buildId":"b1","route":"r","params":{}}\r\n\n   \n{"type":"done"}';
    expect(await collect(streamOf([encoder.encode(text)]))).toEqual([
      { type: "match", buildId: "b1", route: "r", params: {} },
      { type: "done" },
    ]);
  });

  it("yields a frame before the stream closes", async () => {
    let push: ((text: string) => void) | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(encoder.encode(text));
      },
    });
    const frames = readNDJSON(stream);
    push?.('{"type":"do');
    const next = frames.next();
    push?.('ne"}\n');
    expect(await next).toEqual({ done: false, value: { type: "done" } });
    await frames.return(undefined);
  });

  it("throws DataStreamError on a malformed line", async () => {
    const stream = streamOf([encoder.encode('{"type":"done"}\nnot json\n')]);
    await expect(collect(stream)).rejects.toBeInstanceOf(DataStreamError);
  });

  it("throws the abort reason and cancels the stream when aborted", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const controller = new AbortController();
    const reading = collect(stream, controller.signal);
    controller.abort(new Error("gone"));
    await expect(reading).rejects.toThrow("gone");
    expect(cancelled).toBe(true);
  });
});

/**
 * A stream with `text` that records whether it was read to EOF or cancelled.
 * With no queue it closes only when a reader asks past `text`, so a reader
 * that stops early sees it still open.
 */
function tracked(text: string) {
  const state = { cancelled: false, pulledEnd: false };
  let sent = false;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent) {
          state.pulledEnd = true;
          controller.close();
          return;
        }
        sent = true;
        controller.enqueue(encoder.encode(text));
      },
      cancel() {
        state.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, state };
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));
const matchLine = '{"type":"match","buildId":"b1","route":"r","params":{}}\n';

describe("readNDJSON after the last frame", () => {
  for (const last of [
    '{"type":"done"}',
    '{"type":"redirect","location":"/login"}',
    '{"type":"status","status":403}',
  ]) {
    it(`reads to EOF instead of cancelling when the caller stops at ${last}`, async () => {
      const { stream, state } = tracked(`${matchLine}${last}\n`);
      for await (const frame of readNDJSON(stream)) {
        if (frame.type !== "match") break;
      }
      await tick();
      expect(state.cancelled).toBe(false);
      expect(state.pulledEnd).toBe(true);
    });
  }

  it("does not cancel a stream read to EOF", async () => {
    const { stream, state } = tracked(`${matchLine}{"type":"done"}\n`);
    expect(await collect(stream)).toHaveLength(2);
    expect(state.cancelled).toBe(false);
  });

  it("cancels when the caller stops at a frame that isn't last", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(matchLine));
      },
      cancel() {
        cancelled = true;
      },
    });
    for await (const frame of readNDJSON(stream)) {
      if (frame.type === "match") break;
    }
    expect(cancelled).toBe(true);
  });

  it("cancels the drain when the signal aborts", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"type":"done"}\n'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const controller = new AbortController();
    for await (const frame of readNDJSON(stream, controller.signal)) {
      if (frame.type === "done") break;
    }
    await tick();
    expect(cancelled).toBe(false);
    controller.abort();
    expect(cancelled).toBe(true);
  });
});

describe("parseFrame", () => {
  it.each([
    ["an array", "[]"],
    ["an unknown type", '{"type":"nope"}'],
    ["an unknown field", '{"type":"done","extra":1}'],
    ["a match without params", '{"type":"match","buildId":"b","route":"r"}'],
    ["a data frame without data", '{"type":"data","key":"k","ok":true}'],
    [
      "an unknown error code",
      '{"type":"data","key":"k","ok":false,"error":{"code":"boom"}}',
    ],
    [
      "an error with a stack",
      '{"type":"data","key":"k","ok":false,"error":{"code":"timeout","stack":"x"}}',
    ],
    ["an off-origin redirect", '{"type":"redirect","location":"//evil.com"}'],
    ["a backslash redirect", '{"type":"redirect","location":"/\\\\evil.com"}'],
    ["a 3xx status", '{"type":"status","status":302}'],
    ["a context frame without context", '{"type":"context"}'],
    ["a context that is an array", '{"type":"context","context":[1]}'],
    ["a context that is null", '{"type":"context","context":null}'],
    ["a context frame with a key", '{"type":"context","context":{},"key":"k"}'],
  ])("rejects %s", (_name, line) => {
    expect(() => parseFrame(line)).toThrow(DataStreamError);
  });

  it("keeps a null data value and an error without a message", () => {
    expect(
      parseFrame('{"type":"data","key":"k","ok":true,"data":null}'),
    ).toEqual({ type: "data", key: "k", ok: true, data: null });
    expect(
      parseFrame(
        '{"type":"data","key":"k","ok":false,"error":{"code":"timeout"}}',
      ),
    ).toEqual({
      type: "data",
      key: "k",
      ok: false,
      error: { code: "timeout" },
    });
  });

  it("reads a context frame", () => {
    expect(
      parseFrame('{"type":"context","context":{"auth":{"viewer":{"id":"u1"}},"org":"acme"}}'),
    ).toEqual({ type: "context", context: { auth: { viewer: { id: "u1" } }, org: "acme" } });
  });
});
