export {
  buildHref,
  href,
  type BackArgs,
  type BackDestination,
  type HrefArgs,
  type HrefOptions,
  type RouteBack,
  type RouteContract,
  type RouteHasNoSearchSchema,
  type RouteId,
  type RouteMeta,
  type RouteParams,
  type RouteSearch,
  type SearchValue,
  type UntypedHrefOptions,
} from "./href.js";
export {
  ClientOnly,
  clientOnly,
  createHydrated,
  eagerClientComponent,
  type ClientOnlyBoundaryProps,
  type ClientOnlyComponent,
  type ClientOnlyProps,
} from "./client-only.js";
export {
  clearClientCapabilities,
  defineClientCapability,
  getClientCapability,
  type ClientCapabilityHooks,
  type ClientCapabilityInput,
  type ClientCapabilityOutput,
} from "./capabilities.js";
import type { RouteBack } from "./href.js";
import { READ_ADAPTER } from "./internal.js";

// ---------------------------------------------------------------------------
// Registries the app fills in through module augmentation.
//
//   declare module "@lunarhue/gosolid" {
//     interface ServerCapabilities { "machine.get": { input: { id: string }; output: Machine } }
//   }
//
// `gosolid gen` writes ServerCapabilities and ServerMiddleware into
// .gosolid/capabilities.gen.d.ts, and the Vite plugin writes RouteRegistry.
// AppMeta is the app's own, for route metadata only TypeScript reads.
// ---------------------------------------------------------------------------

/** Route metadata only the client reads, such as how a peek opens. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface AppMeta {}

/**
 * Every route by id, with its `params`, `search`, effective `meta` and
 * `contract`. The Vite plugin generates it. Read an entry through
 * `RouteParams`, `RouteSearch`, `RouteMeta` and `RouteContract`.
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface RouteRegistry {}

/** Each Go loader or capability by name, as `{ input; output }`. */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface ServerCapabilities {}

/**
 * Each Go middleware by name, as `{ rule; context }`. `context` is the
 * client value, C in Go's `Middleware[R, S, C]`. A middleware whose C is
 * `NoClient` has only a `rule`, and adds nothing to `context`.
 */
// oxlint-disable-next-line typescript/no-empty-interface, typescript/no-empty-object-type
export interface ServerMiddleware {}

// ---------------------------------------------------------------------------
// The contract with the Go server. contract/routes.json and the
// contract/*.ndjson streams are fixtures of these shapes.
// ---------------------------------------------------------------------------

/** A JSON value. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/** Stands for a matched route param in a capability's input. */
export type ParamRef<Name extends string = string> = {
  readonly $param: Name;
};

/** Stands for the URL's query param `Name` in a capability's input: its first value, or `""` without one. */
export type QueryRef<Name extends string = string> = {
  readonly $search: Name;
};

/**
 * One `data` entry of a route: which capability loads it, and with what input.
 * In routes.json, a layout's keys are `$layout[i].key`, `i` being its index in
 * `layouts`; keys starting with `$` are otherwise reserved.
 */
export interface DataDescriptor {
  readonly capability: string;
  /** A ParamRef is replaced by the matched param and a QueryRef by the query param. Anything else is sent as it is. */
  readonly input: { readonly [key: string]: JsonValue | ParamRef | QueryRef };
  /** Set by `optional()`: a failure stays on the key's own DataRead. Without it, a failed key fails the page. */
  readonly optional?: true;
}

/** One route in routes.json. */
export interface RouteEntry {
  /** Unique and stable across builds. */
  readonly id: string;
  /** A Go `net/http` pattern, such as `/machines/{id}`. */
  readonly path: string;
  /** The names of the `{param}` segments in `path`, in order. */
  readonly params: readonly string[];
  /**
   * Set when the route ends in an optional catch-all `[[...name]]`. `path`
   * ends in `{name...}`, and the route also matches the path without that
   * segment, `/docs` for `/docs/{name...}` or `/` for `/{name...}`, with the
   * param set to `""`.
   */
  readonly optionalSplat?: true;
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
 * through with at least one value; without it the context is empty. One
 * after another, or after data, is the not-found page's, and comes before the
 * required key that found nothing.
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

/** Middleware, or a loader, sent the client elsewhere. It ends the stream. The route's middleware's is the only frame; a loader's, or the not-found page's middleware's, follows match. */
export interface RedirectFrame {
  readonly type: "redirect";
  /** A path on the same origin, such as `/auth/login?next=/machines/m1`. */
  readonly location: string;
}

/** Middleware stopped the request with a 4xx or 5xx status. It is the only frame, unless the not-found page's middleware sent it. */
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

// `gosolid gen` writes Record<string, never> for a Go input without fields. An
// input whose fields are all optional isn't one, and neither is any or never.
type TakesNoInput<Input> = [Input] extends [never]
  ? false
  : string extends keyof Input
    ? [Input[string]] extends [never]
      ? true
      : false
    : false;

/** The name of a capability that takes no input, such as a `gosolid.NewLoaderNoInput` loader. */
export type CapabilityWithoutInput = {
  [Name in CapabilityName]: TakesNoInput<CapabilityInput<Name>> extends true ? Name : never;
}[CapabilityName];

declare const needsInput: unique symbol;

/**
 * Named in the type error for a `cap()` call that leaves out an input the
 * capability takes. No value has this type. Pass the input as the second argument.
 */
export interface CapabilityNeedsInput {
  readonly [needsInput]: never;
}

/** The `input` argument of `cap()`: undefined will do when the capability takes none. */
export type CapInput<Name extends CapabilityName> =
  | BoundInput<CapabilityInput<Name>>
  | ([Name] extends [CapabilityWithoutInput] ? undefined : never);

/** A capability's input, where a string field, optional or not, may come from a route param or a query param instead. */
export type BoundInput<Input> = {
  readonly [Key in keyof Input]: BoundValue<Input[Key]>;
};

type BoundValue<T> = T extends string ? T | ParamRef | QueryRef : T extends object ? BoundInput<T> : T;

/**
 * A call to a capability, as declared in a route's `data`. `Read` is what the
 * route's component and `head` get for the key: a DataRead of the
 * capability's output, or what the declaration's own ReadAdapter returns.
 */
export interface CapabilityRef<Name extends CapabilityName = CapabilityName, Read = DataRead<CapabilityOutput<Name>>> extends DataDescriptor {
  readonly capability: Name;
  /** Under a symbol, so JSON and routes.json leave it out and a spread keeps it. */
  readonly [READ_ADAPTER]?: (read: never, input: never) => Read;
}

/**
 * Turns the router's read of one data key into the interface the app wants
 * pages, layouts and `head` to get. `read` is the value Go sent, on the server
 * and in the browser alike, and `input` the call's input with params and query
 * params filled in.
 *
 * It runs in a reactive owner of its own. In the browser that is once per view
 * and call: the view keeps the owner while it shows the same call, through
 * revalidations and navigations that don't change the input, and disposes it
 * otherwise. The server may run it again when a suspended render resumes. Call `read.data()` inside the accessors you return, so
 * a value still streaming suspends only what reads it, and start subscriptions
 * in an effect, which never runs on the server.
 */
export type ReadAdapter<Name extends CapabilityName, Read> = (read: DataRead<CapabilityOutput<Name>>, input: CapabilityInput<Name>) => Read;

/** Middleware name to rule, plus the app's own AppMeta. */
export type MetaInput = AppMeta & {
  readonly [Name in keyof ServerMiddleware]?: ServerMiddleware[Name] extends { readonly rule: infer Rule } ? Rule : never;
};

// One overload per argument count, so an error in a call names the argument
// at fault and not "No overload matches this call".
/**
 * Declares a call to the Go capability `name`. The page reads it as a DataRead
 * of the capability's output, or as whatever `adapter` returns. A capability
 * that takes no input needs none: `cap("site.info")` sends `{}`.
 */
export function cap<Name extends CapabilityName>(name: Name, input: CapInput<Name>): CapabilityRef<Name>;
/** Declares a call to a capability that takes no input, and sends `{}`. */
export function cap<Name extends CapabilityName>(
  name: Name & ([Name] extends [CapabilityWithoutInput] ? unknown : CapabilityNeedsInput),
): CapabilityRef<Name>;
export function cap<Name extends CapabilityName, Read>(
  name: Name,
  input: CapInput<Name>,
  adapter: ReadAdapter<Name, Read>,
): CapabilityRef<Name, Read>;
export function cap<Name extends CapabilityName>(
  name: Name,
  input?: CapInput<Name>,
  adapter?: ReadAdapter<Name, unknown>,
): CapabilityRef<Name, unknown> {
  // BoundInput of a JSON-shaped capability input is JSON plus ParamRefs and QueryRefs.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const call = { capability: name, input: (input === undefined ? {} : input) as DataDescriptor["input"] };
  return adapter === undefined ? call : { ...call, [READ_ADAPTER]: adapter };
}

/**
 * Marks a route's `data` entry as optional: `optional(cap("stats.get", {}))`.
 * When its loader fails, the page still renders with the response status it
 * would have had, and the key's DataRead has `status() === "error"`.
 *
 * Without it a key is required. A cold load whose required key fails answers
 * 404 with `not-found.tsx` when the loader found nothing, and otherwise 500
 * with the nearest `error.tsx`. A navigation shows the same.
 *
 * Returns `ref` with its own type, so the key reads as it did before.
 */
export function optional<const Ref extends DataDescriptor>(ref: Ref): Ref & { readonly optional: true } {
  return { ...ref, optional: true };
}

/** Stands for the matched route param `name` in a capability's input. */
export function param<const Name extends string>(name: Name): ParamRef<Name> {
  return { $param: name };
}

/**
 * Stands for the URL's query param `name` in a capability's input, so
 * `cap("machine.list", { page: query("page") })` loads `/machines?page=2`
 * with `{ page: "2" }`. A route that reads one loads its data again when that
 * param changes; other query params stay on the client.
 */
export function query<const Name extends string>(name: Name): QueryRef<Name> {
  return { $search: name };
}

// ---------------------------------------------------------------------------
// <head> tags. head.ts merges and writes them.
// ---------------------------------------------------------------------------

/**
 * One `<meta>` tag, as its attributes. Each shape is a real kind of `<meta>`:
 * `{ name, content }`, `{ property, content }` for Open Graph,
 * `{ "http-equiv", content }` or `{ charset }`. Common values autocomplete,
 * and any other string still passes.
 */
export type HeadMeta =
  | {
      readonly name:
        | "description"
        | "robots"
        | "viewport"
        | "theme-color"
        | "author"
        | "twitter:card"
        | "twitter:title"
        | "twitter:description"
        | "twitter:image"
        | (string & {});
      readonly content: string;
      readonly media?: string;
    }
  | {
      readonly property: "og:title" | "og:description" | "og:image" | "og:url" | "og:type" | "og:site_name" | (string & {});
      readonly content: string;
    }
  | { readonly "http-equiv": "refresh" | "content-security-policy" | "x-ua-compatible" | (string & {}); readonly content: string }
  | { readonly charset: "utf-8" | (string & {}) };

/**
 * One `<link>` tag, as its attributes: `{ rel: "canonical", href: "https://..." }`.
 * Common `rel` and `as` values autocomplete, and any other string passes.
 * The attributes are a fixed set, so a typo such as `herf` fails to compile.
 */
export type HeadLink = {
  readonly rel:
    | "canonical"
    | "icon"
    | "apple-touch-icon"
    | "stylesheet"
    | "preload"
    | "preconnect"
    | "dns-prefetch"
    | "manifest"
    | "alternate"
    | (string & {});
  readonly href: string;
  readonly as?: "script" | "style" | "font" | "image" | "fetch" | "document" | (string & {});
  readonly type?: string;
  readonly sizes?: string;
  readonly media?: string;
  readonly crossorigin?: "anonymous" | "use-credentials" | "";
  readonly hreflang?: string;
  readonly title?: string;
  readonly integrity?: string;
  readonly referrerpolicy?: string;
  readonly fetchpriority?: "high" | "low" | "auto";
  readonly blocking?: "render";
  readonly imagesrcset?: string;
  readonly imagesizes?: string;
  readonly color?: string;
};

/** A route's `head`, or what its `head` function returns. */
export interface HeadDescriptor {
  readonly title?: string;
  /**
   * Wraps the titles of the routes nested inside this one: `"%s | Acme"`, or a
   * function of the title. A layout sets it, and its pages give only `title`.
   * A nested template replaces this one for the routes inside it.
   *
   * A function also makes the default title: when no route inside sets a
   * title, it gets `undefined`, as in
   * `(title) => (title ? \`${title} | Acme\` : "Acme")`.
   *
   * `null` opts this route and the routes inside it out of the templates
   * above, so `{ title: "Sign in", titleTemplate: null }` gives "Sign in".
   */
  readonly titleTemplate?: string | ((title?: string) => string) | null;
  readonly meta?: readonly HeadMeta[];
  readonly links?: readonly HeadLink[];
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
  /** `error` shows only for an `optional()` key; a required one replaces the page. */
  readonly status: () => DataStatus;
  /** The error, while status is "error". */
  readonly error: () => Error | undefined;
  /**
   * Loads the path's data again, this key's with it. A failed key goes back to
   * `pending`. Every key with a value keeps it until its new one arrives.
   */
  readonly retry: () => void;
}

/** A route's `data`: data key to the capability that loads it. */
export type DataInput = { readonly [key: string]: CapabilityRef<CapabilityName, unknown> };

/** The reads a page gets for a route's `data`: what each entry's adapter returns, or a DataRead. */
export type DataReads<Data> = {
  readonly [Key in keyof Data]: Data[Key] extends CapabilityRef<infer Name, infer Read>
    ? unknown extends Read
      ? DataRead<CapabilityOutput<Name>>
      : Read
    : never;
};

/** What a route without a `search` schema parses its query into. */
export type NoSearch = { readonly [key: string]: never };

/** What a route's `head` function gets: the same params, search, data and context as its component. */
export interface HeadArgs<Data = { readonly [key: string]: DataRead<unknown> }, Search = NoSearch, Context = MiddlewareContextValue> {
  readonly params: { readonly [name: string]: string };
  /** The parsed query, as an accessor. */
  readonly search: () => Search;
  readonly data: Data;
  /** The context of the route's own `meta`, or every middleware's when it has none. */
  readonly context: Context;
}

/** The context of a route's own `meta`, or any middleware context when it names none. */
type OwnContext<Meta> = [Extract<keyof Meta, keyof ServerMiddleware>] extends [never]
  ? MiddlewareContextValue
  : InferContext<[{ readonly route: { readonly meta: Meta } }]>;

/** A route's `head`: tags as they are, or a function of the route's props. */
export type RouteHead<Args = HeadArgs> = HeadDescriptor | ((args: Args) => HeadDescriptor);

/** What `defineRoute` takes and returns. Every key is optional. */
// oxlint-disable-next-line typescript/no-empty-object-type
export interface RouteDefinition<Meta = {}, Search extends StandardSchemaV1 = StandardSchemaV1<unknown, NoSearch>, Data = {}> {
  /** Middleware name to rule, plus AppMeta. Layouts give theirs to every route under them. */
  readonly meta?: Meta;
  /** The query schema, any Standard Schema v1. The page reads it as `props.search()`. */
  readonly search?: Search;
  /** Data key to the Go capability that loads it, as `cap()` returns. */
  readonly data?: Data;
  /** The route's `<title>`, `<meta>` and `<link>` tags. */
  readonly head?: RouteHead<
    HeadArgs<DataReads<Data>, StandardSchemaV1.InferOutput<Search>, OwnContext<Meta>>
  >;
  /**
   * Where `navigate.back()` goes when the view has no known entry to go back
   * to, as after a direct load. A page's comes before its layouts', and an
   * inner layout's before an outer one's.
   */
  readonly back?: RouteBack<StandardSchemaV1.InferOutput<Search>>;
}

/**
 * A page's or layout's route, exported as `route`:
 *
 *     export const route = defineRoute({
 *       meta: { auth: { session: "required" } },
 *       search: v.object({ tab: v.optional(v.string(), "overview") }),
 *       data: { machine: cap("machine.get", { id: param("id") }) },
 *       head: ({ data }) => ({ title: data.machine.data()?.hostname ?? "Machine" }),
 *     });
 *
 * Returns `route` unchanged; it only checks the types. `head` gets its
 * `data` and `search` types from the keys beside it.
 */
export function defineRoute<
  // oxlint-disable-next-line typescript/no-empty-object-type
  const Meta extends MetaInput = {},
  Search extends StandardSchemaV1 = StandardSchemaV1<unknown, NoSearch>,
  // oxlint-disable-next-line typescript/no-empty-object-type
  const Data extends DataInput = {},
>(route: RouteDefinition<Meta, Search, Data>): RouteDefinition<Meta, Search, Data> {
  return route;
}

// oxlint-disable-next-line typescript/no-empty-object-type
type RouteOf<Module> = Module extends { readonly route?: infer Route } ? NonNullable<Route> : {};

/** The `data` prop a route module's `route.data` gives its page. */
export type InferData<Module> = "data" extends keyof RouteOf<Module>
  ? DataReads<NonNullable<RouteOf<Module>["data" & keyof RouteOf<Module>]>>
  : { readonly [key: string]: never };

/** The parsed search params of a route module's `route.search` schema. */
export type InferSearch<Module> = RouteOf<Module> extends { readonly search?: infer Schema }
  ? NonNullable<Schema> extends infer Own extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<Own>
    : NoSearch
  : NoSearch;

/**
 * What the generated registry stores for a page's `RouteContract` export: the
 * type as the page wrote it, or undefined without one. The registry names
 * the export under a `@ts-ignore`, and TypeScript types a missing one as an
 * `any` that turns a conditional type testing it into another `any`. Inside a
 * tuple it can be told apart: 0 fits `1 & Contract` only when Contract is `any`.
 */
export type InferContract<Contract> = [0] extends [1 & Contract] ? undefined : Contract;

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
// Effective route meta.
// ---------------------------------------------------------------------------

type MetaOf<Module> = RouteOf<Module> extends { readonly meta?: infer Meta } ? NonNullable<Meta> : {};

type RequiredKeys<T> = { [Key in keyof T]-?: {} extends Pick<T, Key> ? never : Key }[keyof T];

type Flatten<T> = { [Key in keyof T]: T[Key] };

/**
 * `Inner` over `Outer`, one key deep, as Object.assign merges them. A key
 * `Inner` may leave out can still hold the outer value, so it gets both.
 * Mapping over `keyof Outer` and `keyof Inner` keeps their `?` and `readonly`.
 * Each member of a union merges on its own.
 */
type MergeMeta<Outer, Inner> = Outer extends unknown
  ? Inner extends unknown
    ? Flatten<
        {
          [Key in keyof Outer as Key extends RequiredKeys<Inner> ? never : Key]: Outer[Key] | (Key extends keyof Inner ? Required<Inner>[Key] : never);
        } & {
          [Key in keyof Inner as Key extends RequiredKeys<Inner> ? Key : Key extends keyof Outer ? never : Key]: Inner[Key];
        }
      >
    : never
  : never;

/**
 * The meta a chain of route modules gives, outermost first, merged the way
 * routes.json and `useRouteMeta()` merge it: an inner module replaces a whole
 * key, and a key it leaves out keeps the outer value. A key no module names isn't
 * there. `InferMeta<[typeof Page]>` is what the page itself declares, without
 * its layouts.
 */
export type InferMeta<Chain extends readonly unknown[], Merged = {}> = Chain extends readonly [infer Head, ...infer Rest]
  ? InferMeta<Rest, MergeMeta<Merged, MetaOf<Head>>>
  : Merged;

// ---------------------------------------------------------------------------
// Middleware context.
// ---------------------------------------------------------------------------

/** The middlewares that send the client a context, leaving out Go's `NoClient` ones. */
type ClientMiddleware = {
  readonly [Name in keyof ServerMiddleware]: ServerMiddleware[Name] extends { readonly context: unknown } ? Name : never;
}[keyof ServerMiddleware];

type ChainMiddleware<Chain> = Chain extends readonly [infer Head, ...infer Rest]
  ? Extract<keyof MetaOf<Head>, ClientMiddleware> | ChainMiddleware<Rest>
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
 * middleware named in any module's `route.meta`, the context Go declared for the
 * rule the innermost of them gives.
 */
export type InferContext<Chain extends readonly unknown[]> = {
  readonly [Name in ChainMiddleware<Chain>]: MiddlewareContext<Name, ChainRule<Chain, Name>>;
};
