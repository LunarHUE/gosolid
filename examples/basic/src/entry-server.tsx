// The server bundle. Go's QuickJS runtime calls __render once per page
// request, after the route's middleware let it through.
import { createMemoryHistory, type DataDescriptor, type JsonValue, type ParamRef } from "@lunarhue/solidgo";
import { createSharedDataCache } from "@lunarhue/solidgo/router";
import { Hydration, HydrationScript, NoHydration, renderToStream } from "@solidjs/web";
import { App } from "./app.tsx";
import { CLIENT_ENTRY } from "./document.ts";
import { matchRoute, routesFor } from "./routes.ts";

/** What Go passes to __render. */
interface RenderRequest {
  readonly url: string;
  readonly buildId: string;
  readonly views: readonly { readonly name: string; readonly path: string }[];
  readonly contexts?: readonly { readonly [name: string]: unknown }[];
}

/** The host functions Go's QuickJS prelude defines. */
interface Host {
  __render?: (req: RenderRequest) => void;
  __hostWrite(chunk: string): void;
  __hostDone(error?: unknown): void;
  __goFetch(name: string, input: JsonValue): Promise<JsonValue>;
}

// oxlint-disable-next-line typescript/no-unsafe-type-assertion
const host = globalThis as unknown as Host;

const isParamRef = (value: JsonValue | ParamRef): value is ParamRef => typeof value === "object" && value !== null && "$param" in value;

function inputOf(descriptor: DataDescriptor, params: Readonly<Record<string, string>>): JsonValue {
  const input: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(descriptor.input)) input[key] = isParamRef(value) ? (params[value.$param] ?? "") : value;
  return input;
}

async function render(req: RenderRequest): Promise<void> {
  // QuickJS has no URL, and req.url is a path plus query anyway.
  const pathname = req.views[0]?.path ?? req.url.replace(/[?#].*$/s, "");
  const routes = await routesFor(pathname);
  const cache = createSharedDataCache();

  // Every loader of the route starts now, side by side, and the cache takes
  // each value as it lands. A read outside <Loading> holds the shell until
  // its key is in; one inside streams its fragment later.
  const found = matchRoute(pathname);
  const page = found === undefined ? undefined : routes.find((route) => route.id === found.route.id)?.page;
  const data = page === undefined || typeof page === "function" ? undefined : page.data;
  const fetches: Record<string, Promise<JsonValue>> = {};
  for (const [key, descriptor] of Object.entries(data ?? {})) {
    fetches[key] = host["__goFetch"](descriptor.capability, inputOf(descriptor, found?.params ?? {}));
  }
  cache.stream(pathname, fetches);

  const stream = renderToStream(() => (
    <NoHydration>
      <html lang="en">
        <head>
          <meta charset="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="solidgo-build-id" content={req.buildId} />
          <link rel="icon" href="data:," />
          <HydrationScript />
          {/* Not async: the client hydrates once the whole stream is in. */}
          <script type="module" src={CLIENT_ENTRY} />
        </head>
        <body>
          <div id="app">
            <Hydration>
              <App routes={routes} cache={cache} history={createMemoryHistory([req.url])} context={req.contexts?.[0]} />
            </Hydration>
          </div>
        </body>
      </html>
    </NoHydration>
  ));
  stream.pipe({ write: (chunk) => host["__hostWrite"](chunk), end: () => host["__hostDone"]() });
}

host["__render"] = (req) => {
  render(req).catch((error: unknown) => host["__hostDone"](error));
};
