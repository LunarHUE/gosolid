// The browser side of `/_data`. `load(path)` reads the route's NDJSON stream
// and settles one reactive slot per data key as its frame arrives, so a page
// renders each key the moment its loader finishes.
//
// Each load gets a navigation id and an AbortController. A newer load aborts
// the older request, and frames the older one already parsed are dropped by
// the id check, so a slow response can't overwrite the page the user moved to.
//
// The client also keeps the route's middleware context from the last load
// that got past the middleware: the context frame's value, or an empty one
// when the stream had data or ended without that frame.
//
// Nothing here touches `window` or `fetch` until a load runs, so the module is
// safe to import during server rendering.
import { createSignal, type Accessor, type Setter } from "solid-js";
import type { DataErrorCode, DataRead, DataStatus, JsonValue, MiddlewareContextValue } from "./index.js";
import { DataStreamError, readNDJSON, type AbortSignalLike, type ByteStream } from "./ndjson.js";

/** Why a data key failed: a server error code, or a failure on the client's side. */
export type DataLoadErrorCode =
  | DataErrorCode
  /** The stream finished without a frame for the key. */
  | "key_missing"
  /** The stream closed before its last frame. */
  | "stream_truncated"
  /** The request failed or the server didn't answer with a stream. */
  | "network_error"
  /** The server sent a line that isn't a valid frame. */
  | "bad_frame";

/** The error a DataRead reports. `message` is safe to show and starts with `gosolid[GS601]:`; `code` says what failed. */
export class DataLoadError extends Error {
  override readonly name = "DataLoadError";
  readonly code: DataLoadErrorCode;

  constructor(code: DataLoadErrorCode, message?: string) {
    super(`gosolid[GS601]: ${message ?? code}`);
    this.code = code;
  }
}

const serverCodes: readonly unknown[] = ["not_found", "loader_failed", "timeout", "forbidden", "bad_path"] satisfies DataErrorCode[];
const isServerCode = (code: unknown): code is DataErrorCode => serverCodes.includes(code);

/** The safe code of a loader failure Go reported to a server render: its error's `code`, else `loader_failed`. */
export function errorCode(error: unknown): DataErrorCode {
  return typeof error === "object" && error !== null && "code" in error && isServerCode(error.code) ? error.code : "loader_failed";
}

/**
 * The failures a server render learned of once the shell was out. A read still
 * waiting then is inside `<Loading>`, since one outside holds the shell.
 */
export const afterShell = new WeakSet<DataLoadError>();

/** The init a DataClient passes to `fetch`. */
export interface DataFetchInit {
  readonly signal?: AbortSignalLike | null | undefined;
  readonly headers?: Readonly<Record<string, string>>;
}

/** The parts of a `Response` a DataClient reads. */
export interface DataResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ByteStream | null;
}

/**
 * Called when the server runs another build than the client. From a
 * `<RouterView>`, `targetPath` is the page's whole destination, with its query
 * and hash. From a client used on its own, it is the path given to `load`.
 * Throw if a page load can't help: the load then ends as failed.
 */
export type VersionSkewHandler = (targetPath: string, serverBuildId?: string) => void;

/** Settings for createDataClient. */
export interface DataClientOptions {
  /** This client's build ID. A server on another build triggers `onVersionSkew`. Unset skips the check. */
  readonly buildId?: string;
  /** Where the stream is served. Defaults to `/_data`. */
  readonly endpoint?: string;
  /** The fetch to use. Defaults to the global one. A real `fetch` fits. */
  fetch?(url: string, init: DataFetchInit): Promise<DataResponse>;
  /** Defaults to a full page load of `targetPath`, so the new build serves it. */
  readonly onVersionSkew?: VersionSkewHandler;
  /** Middleware sent the viewer to `location`, a same-origin path. */
  readonly onRedirect?: (location: string) => void;
  /** Middleware stopped the request with `status`, or the server refused the path. */
  readonly onStatus?: (status: number) => void;
  /** A data frame settled `key` with `value`, from the current load. */
  readonly onData?: (key: string, value: JsonValue) => void;
  /** A data frame settled `key` with a failure, from the current load. */
  readonly onFail?: (key: string) => void;
  /** The middleware let the current load through and gave this context. Called before any `onData`. */
  readonly onContext?: (context: MiddlewareContextValue) => void;
  /**
   * The current load's required data found nothing, and this is the context
   * for the not-found page. Called before the key fails, and not at all when
   * that page has no middleware the route hasn't run.
   */
  readonly onNotFoundContext?: (context: MiddlewareContextValue) => void;
}

/** How a load ended. */
export type DataLoadResult =
  /** `context` is the middleware context the stream carried, empty without a context frame. */
  | { readonly kind: "done"; readonly context: MiddlewareContextValue }
  | { readonly kind: "redirect"; readonly location: string }
  | { readonly kind: "status"; readonly status: number }
  | { readonly kind: "skew"; readonly buildId: string }
  /** A newer load started before this one finished. */
  | { readonly kind: "superseded" }
  | { readonly kind: "failed"; readonly error: DataLoadError };

/** Loads `/_data` streams into reactive reads. */
export interface DataClient {
  /**
   * Loads the data for `path`, which may carry the query its loaders read,
   * cancelling any load still running. `skip` names layout levels whose
   * keys the client already has: the server doesn't load them, and their
   * reads keep their values.
   */
  load(path: string, skip?: readonly number[]): Promise<DataLoadResult>;
  /** The reactive read for `key`. Reads of one key share their state. */
  createDataRead<T = JsonValue>(key: string): DataRead<T>;
  /**
   * The middleware context of the last load the middleware let through, or
   * undefined before one. Reactive.
   */
  context(): MiddlewareContextValue | undefined;
  /** Settles `key` with a value already in hand, such as one the server rendered, without a request. */
  seed(key: string, value: JsonValue): void;
  /** Settles `key` with a failure already known, such as one from a server render, without a request. */
  fail(key: string, error: DataLoadError): void;
  /** Cancels the running load, if any. */
  abort(): void;
}

/** What the shared cache needs of a DataClient beyond its public interface. */
export interface ReloadableDataClient extends DataClient {
  /** Seeds `target` with every value a read has now, under the key `rename` gives, if any. */
  copyTo(target: DataClient, rename?: (key: string) => string | undefined): void;
  /**
   * Loads `path` as `load` does, except that a read with a value keeps it
   * until the load answers its key. With `key`, a load that breaks off fails
   * only that key and those without a value; without it, every key the load
   * didn't answer.
   */
  reload(path: string, options?: { readonly skip?: readonly number[] | undefined; readonly key?: string | undefined }): Promise<DataLoadResult>;
}

interface SlotState {
  readonly status: DataStatus;
  readonly data?: JsonValue;
  readonly error?: DataLoadError;
}

interface Slot {
  readonly get: Accessor<SlotState>;
  readonly set: Setter<SlotState>;
  /** The last state written. Solid batches writes, so `get()` lags until it flushes. */
  state: SlotState;
}

const pending: SlotState = { status: "pending" };
const emptyContext: MiddlewareContextValue = Object.freeze({});

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

// The globals as this module uses them, undefined where they don't exist.
declare const location: { readonly href: string; assign(url: string): void; replace(url: string): void; reload(): void } | undefined;
declare const fetch: ((url: string, init: DataFetchInit) => Promise<DataResponse>) | undefined;

interface UnloadEvent {
  readonly defaultPrevented: boolean;
  readonly returnValue: unknown;
}

declare const window:
  | {
      addEventListener(type: "beforeunload", listener: (event: UnloadEvent) => void): void;
      removeEventListener(type: "beforeunload", listener: (event: UnloadEvent) => void): void;
      dispatchEvent(event: UnloadEvent): boolean;
    }
  | undefined;
declare const document: { createEvent(type: "BeforeUnloadEvent"): UnloadEvent & { initEvent(type: string, bubbles: boolean, cancelable: boolean): void } } | undefined;

/**
 * One function per router. It tells whether the URL is ahead of the page on
 * screen, as while a navigation loads, by returning what takes the URL back.
 * That resolves to whether the URL is in the same history entry as before.
 */
export const urlsAhead = new Set<() => (() => Promise<boolean>) | undefined>();

const asks = (event: UnloadEvent): boolean => event.defaultPrevented || (event.returnValue !== "" && typeof event.returnValue === "string");

let probing = false;

// Whether the browser would ask before it leaves the page. The page's own
// listeners decide that, so they get to see the event once more.
function wouldAsk(): boolean {
  if (typeof window !== "object" || typeof document !== "object") return false;
  const event = document.createEvent("BeforeUnloadEvent");
  event.initEvent("beforeunload", false, true);
  probing = true;
  try {
    window.dispatchEvent(event);
  } finally {
    probing = false;
  }
  return asks(event);
}

// How long a page that is still here counts as staying, in ticks, so the time
// a prompt is open uses up one tick and not all of them. A page that nothing
// held back is only waiting for the server.
const TICK_MS = 100;
const STAY_TICKS = 10;
const LEAVE_TICKS = 300;

let staying: Promise<void> | undefined;
let ticks = STAY_TICKS;

function onBeforeUnload(event: UnloadEvent): void {
  if (!probing) ticks = asks(event) ? STAY_TICKS : LEAVE_TICKS;
}

/**
 * Resolves once the page turns out to stay though a page load was started, as
 * when the user cancels the browser's prompt. No event tells that, so it waits
 * a second after the prompt for the page to go away.
 */
export function pageStays(): Promise<void> {
  staying ??= new Promise((resolve) => {
    ticks = STAY_TICKS;
    const tick = (): void => {
      ticks -= 1;
      if (ticks > 0) {
        setTimeout(tick, TICK_MS);
        return;
      }
      if (typeof window === "object") window.removeEventListener("beforeunload", onBeforeUnload);
      staying = undefined;
      resolve();
    };
    setTimeout(tick, TICK_MS);
  });
  return staying;
}

/** The last page load, and when the browser was done asking about it, where it asks at once. */
let last: { readonly path: string; readonly at: number } | undefined;

function startLoad(path: string, replace: boolean): void {
  if (typeof location !== "object") return;
  void pageStays();
  if (typeof window === "object") {
    // Last in line, so it sees what the page's own listeners made of the event.
    window.removeEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("beforeunload", onBeforeUnload);
  }
  // The router moves the URL first. Assigning one that has a hash to the same
  // page would only scroll.
  if (new URL(path, location.href).href.split("#")[0] === location.href.split("#")[0]) location.reload();
  else if (replace) location.replace(path);
  else location.assign(path);
  last = { path, at: Date.now() };
}

let returning = false;

/**
 * A full page load of `path`, in a browser. Does nothing elsewhere. With
 * `replace`, it takes the place of the current history entry.
 *
 * The router may have moved the URL already, while the page before is still on
 * screen. If the browser is going to ask before it leaves, the URL goes back to
 * that page first, so a user who cancels has the URL of what they see.
 */
export function loadDocument(path: string, replace = false): void {
  if (typeof location !== "object" || returning) return;
  const takeBack = [...urlsAhead].map((ahead) => ahead()).find((found) => found !== undefined);
  if (takeBack === undefined) {
    // Each view that finds out asks for the same load. One prompt is enough.
    if (last?.path !== path || Date.now() - last.at > TICK_MS * STAY_TICKS) startLoad(path, replace);
    return;
  }
  if (!wouldAsk()) {
    startLoad(path, replace);
    return;
  }
  returning = true;
  const go = (sameEntry: boolean): void => {
    returning = false;
    startLoad(path, sameEntry);
  };
  void takeBack().then(go, () => go(replace));
}

/** `loadDocument` as a `VersionSkewHandler`. */
export function hardNavigate(path: string): void {
  loadDocument(path);
}

function globalFetch(url: string, init: DataFetchInit): Promise<DataResponse> {
  return typeof fetch === "function" ? fetch(url, init) : Promise.reject(new Error("gosolid[GS603]: no global fetch"));
}

/** Creates a client that loads `/_data` streams into reactive reads. */
export function createDataClient(options: DataClientOptions = {}): DataClient {
  return createReloadableDataClient(options);
}

/** `createDataClient`, for the shared cache. */
export function createReloadableDataClient(options: DataClientOptions = {}): ReloadableDataClient {
  const endpoint = options.endpoint ?? "/_data";
  const fetchData = options.fetch?.bind(options) ?? globalFetch;
  const onVersionSkew = options.onVersionSkew ?? hardNavigate;
  const slots = new Map<string, Slot>();
  let navId = 0;
  let controller: AbortController | undefined;
  let currentPath: string | undefined;
  // What a key nothing has settled reads as: pending, or the failure of the
  // load that ended without it. A read made after that must not wait forever.
  let unsettled: SlotState = pending;
  const [context, setContext] = createSignal<MiddlewareContextValue | undefined>(undefined);

  function slot(key: string, initial: SlotState = unsettled): Slot {
    let found = slots.get(key);
    if (found === undefined) {
      // A view that mounts onto cached data can seed it with newer data, from inside its component.
      const [get, set] = createSignal<SlotState>(initial, { ownedWrite: true });
      found = { get, set, state: initial };
      slots.set(key, found);
    }
    return found;
  }

  // A new slot starts with the state, so server rendering never writes a signal.
  function settle(key: string, state: SlotState): void {
    const target = slot(key, state);
    if (target.state !== state) write(target, state);
  }

  function write(target: Slot, state: SlotState): void {
    target.state = state;
    target.set(state);
  }

  function skew(ac: AbortController, path: string, buildId: string): DataLoadResult {
    ac.abort();
    onVersionSkew(path, buildId);
    return { kind: "skew", buildId };
  }

  // `keep` is a reload: values stay until the load answers their keys. A key
  // in it is the one being retried.
  async function start(path: string, skip: readonly number[], keep?: { readonly key?: string | undefined }): Promise<DataLoadResult> {
    navId += 1;
    const id = navId;
    controller?.abort();
    const ac = new AbortController();
    controller = ac;
    currentPath = path;
    const current = (): boolean => id === navId;
    const superseded: DataLoadResult = { kind: "superseded" };
    unsettled = pending;
    const kept = skip.map((level) => `$layout[${level}].`);
    // The values a reload left in place, by key, until it answers them.
    const unanswered = new Map<string, SlotState>();
    for (const [key, target] of slots) {
      if (kept.some((prefix) => key.startsWith(prefix))) continue;
      if (keep !== undefined && target.state.status === "success") unanswered.set(key, target.state);
      else write(target, pending);
    }
    // Fails the keys this load never settled. After a complete stream the
    // route didn't declare them; after a failure they won't arrive. With
    // `only`, the other values left in place stay. A state written since, such
    // as a seed, isn't this load's to fail.
    const failUnanswered = (error: DataLoadError, only?: string): void => {
      unsettled = { status: "error", error };
      for (const [key, target] of slots) {
        const left = target.state === unanswered.get(key) && (only ?? key) === key;
        if (left || target.state.status === "pending") write(target, unsettled);
      }
    };
    let loadContext: MiddlewareContextValue | undefined;
    // The first frame past match shows the middleware let the load through.
    // Returns the load's context.
    const adopt = (next: MiddlewareContextValue): MiddlewareContextValue => {
      if (loadContext !== undefined) return loadContext;
      loadContext = next;
      setContext(() => next);
      options.onContext?.(next);
      return next;
    };

    try {
      const response = await fetchData(`${endpoint}?path=${encodeURIComponent(path)}${skip.length > 0 ? `&skip=${skip.join(",")}` : ""}`, {
        signal: ac.signal,
        headers: { accept: "application/x-ndjson" },
      });
      if (!current()) return superseded;
      const serverBuild = response.headers.get("x-build-id");
      if (options.buildId !== undefined && serverBuild !== null && serverBuild !== options.buildId) {
        return skew(ac, path, serverBuild);
      }
      // A bad path or one no route matches gets a JSON error body, not a stream.
      if (!response.ok && response.headers.get("content-type")?.includes("ndjson") !== true) {
        options.onStatus?.(response.status);
        return { kind: "status", status: response.status };
      }
      if (response.body === null) throw new DataLoadError("network_error", `no body (HTTP ${response.status})`);

      for await (const frame of readNDJSON(response.body, ac.signal)) {
        if (!current()) return superseded;
        switch (frame.type) {
          case "match":
            if (options.buildId !== undefined && frame.buildId !== options.buildId) return skew(ac, path, frame.buildId);
            break;
          case "context":
            // One after another, or after data, is the not-found page's.
            if (loadContext === undefined) adopt(frame.context);
            else options.onNotFoundContext?.(frame.context);
            break;
          case "data":
            adopt(emptyContext);
            unanswered.delete(frame.key);
            if (frame.ok) {
              write(slot(frame.key), { status: "success", data: frame.data });
              options.onData?.(frame.key, frame.data);
            } else {
              write(slot(frame.key), { status: "error", error: new DataLoadError(frame.error.code, frame.error.message) });
              options.onFail?.(frame.key);
            }
            break;
          // No abort on the last frames: readNDJSON reads the body to EOF so
          // the browser doesn't log the finished request as aborted.
          case "redirect":
            options.onRedirect?.(frame.location);
            return { kind: "redirect", location: frame.location };
          case "status":
            options.onStatus?.(frame.status);
            return { kind: "status", status: frame.status };
          case "done": {
            const loaded = adopt(emptyContext);
            failUnanswered(new DataLoadError("key_missing"));
            return { kind: "done", context: loaded };
          }
        }
      }
      throw new DataLoadError("stream_truncated");
    } catch (thrown) {
      if (!current() || isAbortError(thrown)) return superseded;
      const error = thrown instanceof DataLoadError ? thrown : new DataLoadError(thrown instanceof DataStreamError ? "bad_frame" : "network_error");
      failUnanswered(error, keep?.key);
      return { kind: "failed", error };
    } finally {
      if (controller === ac) controller = undefined;
    }
  }

  return {
    load: (path, skip = []) => start(path, skip),
    reload: (path, { skip = [], key } = {}) => start(path, skip, { key }),
    context,
    copyTo(target, rename = (key) => key) {
      for (const [key, { state }] of slots) {
        const to = rename(key);
        if (to !== undefined && state.data !== undefined) target.seed(to, state.data);
      }
    },
    createDataRead<T = JsonValue>(key: string): DataRead<T> {
      const { get } = slot(key);
      return {
        // The route's data types say what the loader for this key returns.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        data: () => get().data as T | undefined,
        status: () => get().status,
        error: () => get().error,
        retry: () => {
          if (currentPath !== undefined) void start(currentPath, [], { key });
        },
      };
    },
    seed: (key, value) => settle(key, { status: "success", data: value }),
    fail: (key, error) => settle(key, { status: "error", error }),
    abort() {
      navId += 1;
      controller?.abort();
    },
  };
}

/**
 * Runs `loader`, a dynamic `import()` of a route chunk. If it fails, the
 * chunk most likely belongs to a build the server no longer serves, so
 * `onVersionSkew` loads `targetPath` in full. The error is rethrown.
 */
export async function withChunkSkewFallback<T>(
  loader: () => Promise<T>,
  targetPath: string,
  onVersionSkew: VersionSkewHandler = hardNavigate,
): Promise<T> {
  try {
    return await loader();
  } catch (error) {
    onVersionSkew(targetPath);
    throw error;
  }
}
