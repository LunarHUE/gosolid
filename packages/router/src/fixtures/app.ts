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
  }

  interface ServerMiddleware {
    readonly auth: { readonly rule: { readonly session: "required" | "optional" }; readonly context: { readonly viewer: Viewer } };
  }

  interface AppMeta {
    readonly peek?: { readonly surface: "peek" | "page" };
  }
}

