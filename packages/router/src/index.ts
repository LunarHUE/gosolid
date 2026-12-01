export {
  createBrowserHistory,
  createMemoryHistory,
  type BrowserHistoryOptions,
  type HistoryAction,
  type HistoryLocation,
  type HistoryUpdate,
  type HistoryWindow,
  type LeaveGuard,
  type RouterHistory,
} from "./history.js";
export {
  createScrollManager,
  type OnNavigate,
  type ScrollManager,
  type ScrollManagerOptions,
  type ScrollPosition,
  type ScrollTarget,
} from "./scroll.js";
export {
  buildHref,
  href,
  type HrefArgs,
  type HrefOptions,
  type RouteId,
  type RouteParams,
  type RouteSearch,
  type SearchValue,
  type UntypedHrefOptions,
} from "./href.js";
export { clientOnly, type ClientOnlyComponent, type ClientOnlyProps } from "./client-only.js";
export {
  clearClientCapabilities,
  defineClientCapability,
  getClientCapability,
  type ClientCapabilityHooks,
  type ClientCapabilityInput,
  type ClientCapabilityOutput,
} from "./capabilities.js";

// ---------------------------------------------------------------------------
// Registries the app fills in through module augmentation.
//
//   declare module "@lunarhue/solidgo" {
//     interface ServerCapabilities { "machine.get": { input: { id: string }; output: Machine } }
//   }
//
// `go generate` writes ServerCapabilities and ServerMiddleware into
// capabilities.gen.ts, and the Vite plugin writes RouteRegistry. AppMeta is the
// app's own, for route metadata only TypeScript reads.
// ---------------------------------------------------------------------------

/** Route metadata only the client reads, such as how a peek opens. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface AppMeta {}

/** Every route by id, with its params. The Vite plugin generates it. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface RouteRegistry {}

/** Each Go loader or capability by name, as `{ input; output }`. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface ServerCapabilities {}

/** Each Go middleware by name, as `{ rule; context }`. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface ServerMiddleware {}

// ---------------------------------------------------------------------------
// The contract with the Go server. contract/routes.json and the
// contract/*.ndjson streams are fixtures of these shapes.
// ---------------------------------------------------------------------------

/** A JSON value. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Stands for a matched route param in a capability's input. */
export interface ParamRef<Name extends string = string> {
  readonly $param: Name;
}

/** Stands for the URL's query param `Name` in a capability's input: its first value, or `""` without one. */
export interface SearchRef<Name extends string = string> {
  readonly $search: Name;
}

/**
 * One `data` entry of a route: which capability loads it, and with what input.
 * In routes.json, a layout's keys are `$layout[i].key`, `i` being its index in
 * `layouts`; keys starting with `$` are otherwise reserved.
 */
export interface DataDescriptor {
  readonly capability: string;
  /** A ParamRef is replaced by the matched param and a SearchRef by the query param. Anything else is sent as it is. */
  readonly input: { readonly [key: string]: JsonValue | ParamRef | SearchRef };
}

/** One route in routes.json. */
export interface RouteEntry {
  /** Unique and stable across builds. */
  readonly id: string;
  /** A Go `net/http` pattern, such as `/machines/{id}`. */
  readonly path: string;
  /** The names of the `{param}` segments in `path`, in order. */
  readonly params: readonly string[];
  /** The page file, relative to the app root. */
  readonly module: string;
  /** The layout files that wrap the page, outermost first. */
  readonly layouts: readonly string[];
  /** Middleware name to the rule this route gives it. */
  readonly meta: { readonly [middleware: string]: JsonValue };
  /** Data key to the capability that loads it. */
  readonly data: { readonly [key: string]: DataDescriptor };
}

/** The route table the Vite plugin writes and the Go server embeds. */
export interface RouteManifest {
  readonly version: 1;
  readonly routes: readonly RouteEntry[];
}

/** The first frame of a `/_data` stream. */
export interface MatchFrame {
  readonly type: "match";
  /** A client on another build reloads instead of rendering. */
  readonly buildId: string;
  readonly route: string;
  readonly params: { readonly [name: string]: string };
}

/** What each middleware returned, by middleware name. Pages and layouts get it as `context`. */
export type MiddlewareContextValue = { readonly [name: string]: JsonValue };

/**
 * The route's middleware context. Follows match when the chain let the request
 * through with at least one value; without it the context is empty.
 */
export interface ContextFrame {
  readonly type: "context";
  readonly context: MiddlewareContextValue;
}

/**
 * Why a data key failed. The server logs the real error and sends only this.
 *
 * - `not_found`: the loader found nothing for its input.
 * - `loader_failed`: the loader returned any other error.
 * - `timeout`: the loader ran past the server's data deadline.
 * - `forbidden`: the loader refused the viewer.
 * - `bad_path`: the requested path was malformed or unsafe.
 */
export type DataErrorCode = "not_found" | "loader_failed" | "timeout" | "forbidden" | "bad_path";

/** The error of a failed data frame. */
export interface DataError {
  readonly code: DataErrorCode;
  /** A fixed message safe to show. Never the server's own error text. */
  readonly message?: string;
}

/** One loaded data key. */
export type DataFrame =
  | { readonly type: "data"; readonly key: string; readonly ok: true; readonly data: JsonValue }
  | { readonly type: "data"; readonly key: string; readonly ok: false; readonly error: DataError };

/** The last frame. A stream that closes without it was cut off. */
export interface DoneFrame {
  readonly type: "done";
}

/** Middleware sent the client elsewhere. It follows match and ends the stream. */
export interface RedirectFrame {
  readonly type: "redirect";
  /** A path on the same origin, such as `/auth/login?next=/machines/m1`. */
  readonly location: string;
}

/** Middleware stopped the request with a 4xx or 5xx status. It follows match and ends the stream. */
export interface StatusFrame {
  readonly type: "status";
  readonly status: number;
}

/** One line of a `/_data` NDJSON stream. */
export type DataStreamFrame = MatchFrame | ContextFrame | DataFrame | DoneFrame | RedirectFrame | StatusFrame;

// ---------------------------------------------------------------------------
// Route authoring.
// ---------------------------------------------------------------------------

/** The name of a registered capability. */
export type CapabilityName = Extract<keyof ServerCapabilities, string>;

/** What a capability takes. */
export type CapabilityInput<Name extends CapabilityName> = ServerCapabilities[Name] extends { readonly input: infer I }
  ? I
  : never;

/** What a capability returns. */
export type CapabilityOutput<Name extends CapabilityName> = ServerCapabilities[Name] extends {
  readonly output: infer O;
}
  ? O
  : never;

/** A capability's input, where a string field, optional or not, may come from a route param or a query param instead. */
export type BoundInput<Input> = {
  readonly [Key in keyof Input]: Exclude<Input[Key], undefined> extends string ? Input[Key] | ParamRef | SearchRef : Input[Key];
};

/** A call to a capability, as declared in a route's `data`. */
export interface CapabilityRef<Name extends CapabilityName = CapabilityName> extends DataDescriptor {
  readonly capability: Name;
}

/** Middleware name to rule, plus the app's own AppMeta. */
export type MetaInput = AppMeta & {
  readonly [Name in keyof ServerMiddleware]?: ServerMiddleware[Name] extends { readonly rule: infer Rule } ? Rule : never;
};

/** A route's `meta` export. Returns `meta` unchanged; it only checks the type. */
export function defineMeta<const Meta extends MetaInput>(meta: Meta): Meta {
  return meta;
}

/** A route's `data` export. Returns `data` unchanged; it only checks the type. */
export function defineData<const Data extends { readonly [key: string]: CapabilityRef }>(data: Data): Data {
  return data;
}

/** Declares a call to the Go capability `name`. */
export function cap<Name extends CapabilityName>(name: Name, input: BoundInput<CapabilityInput<Name>>): CapabilityRef<Name> {
  // BoundInput of a JSON-shaped capability input is JSON plus ParamRefs and SearchRefs.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return { capability: name, input: input as DataDescriptor["input"] };
}

/** Stands for the matched route param `name` in a capability's input. */
export function param<const Name extends string>(name: Name): ParamRef<Name> {
  return { $param: name };
}

/**
 * Stands for the URL's query param `name` in a capability's input, so
 * `cap("machine.list", { page: search("page") })` loads `/machines?page=2`
 * with `{ page: "2" }`. A route that reads one loads its data again when that
 * param changes; other query params stay on the client.
 */
export function search<const Name extends string>(name: Name): SearchRef<Name> {
  return { $search: name };
}

// ---------------------------------------------------------------------------
// Reading data in a component.
// ---------------------------------------------------------------------------

/** Where one data read is. */
export type DataStatus = "pending" | "success" | "error";

/** One data key as a page reads it. Each accessor is reactive. */
export interface DataRead<T> {
  /** The value, or undefined until it loads or after an error. */
  readonly data: () => T | undefined;
  readonly status: () => DataStatus;
  /** The error, while status is "error". */
  readonly error: () => Error | undefined;
  /** Loads the key again. */
  readonly retry: () => void;
}

/** The `data` prop a route module's `data` export gives its page. */
export type InferData<Module> = Module extends { readonly data: infer Data }
  ? { readonly [Key in keyof Data]: Data[Key] extends CapabilityRef<infer Name> ? DataRead<CapabilityOutput<Name>> : never }
  : { readonly [key: string]: never };

/** The parsed search params of a route module's `search` schema. */
export type InferSearch<Module> = Module extends { readonly search: infer Schema extends StandardSchemaV1 }
  ? StandardSchemaV1.InferOutput<Schema>
  : { readonly [key: string]: never };

// ---------------------------------------------------------------------------
// Standard Schema v1 (https://standardschema.dev). Search schemas may come from
// any library that implements it, such as Valibot, Zod or ArkType. The router
// only calls `~standard.validate`, and it must answer synchronously.
// ---------------------------------------------------------------------------

/** A schema that implements Standard Schema v1. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

// oxlint-disable-next-line typescript/no-namespace
export declare namespace StandardSchemaV1 {
  /** The `~standard` property. */
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: unknown) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }

  /** What `validate` returns. */
  export type Result<Output> = SuccessResult<Output> | FailureResult;

  export interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }

  export interface FailureResult {
    readonly issues: readonly Issue[];
  }

  /** One validation problem. */
  export interface Issue {
    readonly message: string;
    readonly path?: readonly (PropertyKey | PathSegment)[] | undefined;
  }

  export interface PathSegment {
    readonly key: PropertyKey;
  }

  /** The schema's input and output types. */
  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }

  export type InferInput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["input"];

  export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<Schema["~standard"]["types"]>["output"];
}

// ---------------------------------------------------------------------------
// Middleware context.
// ---------------------------------------------------------------------------

type MetaOf<Module> = Module extends { readonly meta: infer Meta } ? Meta : {};

type ChainMiddleware<Chain> = Chain extends readonly [infer Head, ...infer Rest]
  ? Extract<keyof MetaOf<Head>, keyof ServerMiddleware> | ChainMiddleware<Rest>
  : never;

/** The rule the innermost module naming `Name` gives it. A page overrides its layouts. */
type ChainRule<Chain, Name extends PropertyKey> = Chain extends readonly [...infer Rest, infer Last]
  ? Name extends keyof MetaOf<Last>
    ? MetaOf<Last>[Name]
    : ChainRule<Rest, Name>
  : never;

/** The contexts of the members of a middleware entry whose rule `Rule` satisfies. */
type ContextFor<Entry, Rule> = Entry extends { readonly rule: infer EntryRule; readonly context: infer Context }
  ? [Rule] extends [EntryRule]
    ? Context
    : never
  : never;

type AnyContext<Entry> = Entry extends { readonly context: infer Context } ? Context : never;

/**
 * The context middleware `Name` gives for `Rule`. A middleware whose entry is
 * a union with one `{ rule; context }` member per rule value gets the member
 * the rule picks; a rule no member matches gets every member's context.
 */
export type MiddlewareContext<Name extends keyof ServerMiddleware, Rule> = [ContextFor<ServerMiddleware[Name], Rule>] extends [never]
  ? AnyContext<ServerMiddleware[Name]>
  : ContextFor<ServerMiddleware[Name], Rule>;

/**
 * The context a chain of route modules gets, outermost first: for each
 * middleware named in any module's `meta`, the context Go declared for the
 * rule the innermost of them gives.
 */
export type InferContext<Chain extends readonly unknown[]> = {
  readonly [Name in ChainMiddleware<Chain>]: MiddlewareContext<Name, ChainRule<Chain, Name>>;
};
