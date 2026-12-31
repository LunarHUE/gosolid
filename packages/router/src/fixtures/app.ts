// The registries an app's generated files would fill in, for the tests.

export interface Machine {
  readonly id: string;
  readonly hostname: string;
}

export interface Viewer {
  readonly email: string;
}

declare module "../index.js" {
  interface ServerCapabilities {
    readonly "machine.get": { readonly input: { readonly id: string }; readonly output: Machine };
    readonly "machine.list": { readonly input: { readonly limit: number }; readonly output: readonly Machine[] };
    readonly "machine.search": {
      readonly input: { readonly q: string; readonly page?: string; readonly limit: number };
      readonly output: readonly Machine[];
    };
    readonly "site.info": { readonly input: Record<string, never>; readonly output: string };
    readonly "filter.get": { readonly input: { readonly tag?: string }; readonly output: string };
    // One transport for many documents, whose results Go can't type.
    readonly "live.get": { readonly input: { readonly id: string }; readonly output: string };
    readonly "plain.get": { readonly input: { readonly id: string }; readonly output: string };
    readonly "graphql.run": {
      readonly input: { readonly query: string; readonly variables: { readonly [name: string]: string | number } };
      readonly output: unknown;
    };
  }

  interface ServerMiddleware {
    readonly auth: { readonly rule: { readonly session: "required" | "optional" }; readonly context: { readonly viewer: Viewer } };
    // Shaped like a rule-narrowed entry from `gosolid gen`: one member per rule value.
    readonly org:
      | { readonly rule: { readonly access: "member" }; readonly context: { readonly org: string; readonly member: Viewer } }
      | { readonly rule: { readonly access: "public" }; readonly context: { readonly org: string } };
    // A Go middleware whose client type is NoClient: a rule, no context.
    readonly audit: { readonly rule: { readonly action: string } };
  }

  interface RouteRegistry {
    readonly "/": { readonly params: Record<string, never>; readonly search: { readonly [key: string]: never } };
    readonly "/machines/[id]": {
      readonly params: { readonly id: string };
      readonly search: { readonly tab: "overview" | "logs" };
      readonly meta: { readonly peek: { readonly surface: "peek" } };
      readonly contract: { input?: { draft: string }; result: Machine };
    };
    readonly "/docs/[...path]": { readonly params: { readonly path: string }; readonly search: { readonly [key: string]: never } };
    readonly "/guides/[[...slug]]": { readonly params: { readonly slug?: string | undefined }; readonly search: { readonly [key: string]: never } };
  }

  interface AppMeta {
    readonly peek?: { readonly surface: "peek" | "page" };
    readonly frame?: { readonly title: string; readonly description?: string; readonly width?: "sm" | "md" | "lg" };
  }
}

