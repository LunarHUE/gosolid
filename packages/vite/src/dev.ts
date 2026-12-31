import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { Agent, type IncomingMessage, type ServerResponse } from "node:http";
import { constants, type Http2ServerResponse } from "node:http2";
import { createRequire } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { normalizePath, type Logger, type ProxyOptions, type ViteDevServer } from "vite";
import { CLIENT_TYPES_SUFFIX } from "./client-types.js";
import { formatBrowserLog, type ResolvedLogOptions } from "./logger.js";
import { serializeRouteManifest, type RouteManifest } from "./manifest.js";
import { withBase } from "./virtual.js";

/** The HMR event the dev server sends browsers when Go reports it has restarted. */
export const SERVER_RESTARTED_EVENT = "gosolid:server-restarted";

/**
 * The HMR event the dev server sends browsers when a watched source file
 * changes. Go's dev error page (`DevSourceChangedEvent` in
 * go/gosolid/deverror.go) reloads on it, so fixing the file that broke a
 * server render brings the page back.
 */
export const SOURCE_CHANGED_EVENT = "gosolid:source-changed";

/**
 * The paths the Vite dev server always answers itself. When Go is in front,
 * its dev proxy forwards these same paths to Vite (`devProxyPrefixes` in
 * go/gosolid/devproxy.go), except `/__gosolid/`, so keep the two lists in
 * step. The app's modules in other folders are found by `servesModule`.
 */
export const VITE_PATH_PREFIXES: readonly string[] = ["/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/", "/_client/", "/__gosolid/"];

/**
 * Where Vite's error overlay asks for a file to be opened in the editor. Vite
 * answers it, so this proxy leaves it to Vite. `/__gosolid/serves` claims it, and
 * Go (`devOpenInEditorPath`) forwards it only then.
 */
export const OPEN_IN_EDITOR_PATH = "/__open-in-editor";

/**
 * How long the proxy lets the connection to Go sit idle before the response
 * headers arrive, in milliseconds. After that it drops the request and Vite
 * answers 502. A response that has started may stay quiet for any length of
 * time, as an event stream does.
 */
export const GO_PROXY_TIMEOUT = 30_000;

// Go asks for the file of public/ at the path after this. The proxy sends a
// request in `fromGo` to Vite, since Go is where it came from.
const PUBLIC_PREFIX = "/__gosolid/public/";
const fromGo = new WeakSet();

/** A request as `servesModule` and the proxy's `bypass` read it. */
export type ModuleRequest = Pick<IncomingMessage, "method" | "url" | "headers">;

// Query keys Vite adds to the URLs it writes for a file it serves.
const viteQueries = ["import", "direct", "worker_file"];

/**
 * Whether `req` asks for a file of the app that Vite serves as a module, such
 * as `/lib/helper.ts` or `/routes/page.tsx`. Vite's URLs for such files start
 * with whatever folder they are in, so no list of prefixes covers them, and a
 * Go route may share the folder's name. So this asks for more than a file at
 * that path: the client or the server has to import it, or the URL has to
 * carry a query Vite wrote. `entries` has files the page loads that nothing
 * imports. Opening the URL as a page is always Go's.
 *
 * A `public/` file is Go's too, which asks for it back once its own rules
 * have run (see `installDevEndpoints`), except as a module that some file
 * imports. An imported one that production serves only under `/_client/`,
 * such as `public/assets/logo.png`, is Vite's as well, since dev has no other
 * URL for it.
 *
 * With a `base`, Vite's URLs all start with it, so every other path is Go's.
 */
export function servesModule(server: ViteDevServer, req: ModuleRequest, entries: ReadonlySet<string> = new Set()): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  if (req.headers["sec-fetch-dest"] === "document" || req.headers["sec-fetch-mode"] === "navigate") return false;
  if (server.config.base !== "/") return false;
  const [path = "", query = ""] = (req.url ?? "").split("?", 2);
  const keys = new URLSearchParams(query);
  const shared = publicFile(server.config.publicDir, path);
  if (shared !== undefined && (keys.has("import") || (entries.has(shared) && /^\/assets\/|\/\./.test(path)))) return true;
  let file: string;
  try {
    file = normalizePath(resolve(server.config.root, `.${decodeURIComponent(path)}`));
    if (!inside(server.config.root, file) || !statSync(file).isFile()) return false;
  } catch {
    // Not a path, or no such file.
    return false;
  }
  if (entries.has(file)) return true;
  if (viteQueries.some((key) => keys.has(key))) return true;
  return Object.values(server.environments).some((environment) => (environment.moduleGraph.getModulesByFile(file)?.size ?? 0) > 0);
}

/** The file in `publicDir` that `path`, still percent-encoded, names, or undefined when there is none. */
export function publicFile(publicDir: string, path: string): string | undefined {
  if (publicDir === "" || path.endsWith("/")) return undefined;
  try {
    const file = normalizePath(resolve(publicDir, `.${decodeURIComponent(path)}`));
    return inside(publicDir, file) && statSync(file).isFile() ? file : undefined;
  } catch {
    // Not a path, or no such file.
    return undefined;
  }
}

/**
 * The module the browser gets for an asset import such as `./logo.png` or
 * `./app.css?url`: its default export is the asset's URL on the dev server, or
 * a `data:` URL. The dev ssr.js uses it as is, so both sides render the same
 * one. Undefined when `id` isn't an asset or a plugin turns it into something
 * else. `onFile` hears of each file the page will then ask for.
 */
export async function loadDevAsset(server: ViteDevServer, id: string, onFile: (file: string) => void): Promise<string | undefined> {
  const [path = "", query = ""] = id.split("?", 2);
  const keys = new URLSearchParams(query);
  if (id.startsWith("\0") || ["raw", "worker", "sharedworker"].some((key) => keys.has(key))) return undefined;
  const client = server.environments.client;
  if (!keys.has("url") && !client.config.assetsInclude(path)) return undefined;
  const loaded = await client.pluginContainer.load(id);
  const code = typeof loaded === "string" ? loaded : loaded?.code;
  if (code === undefined || !/^export default "(?:[^"\\]|\\.)*";?\s*$/.test(code)) return undefined;
  // Vite reads a public/ file's id as its URL, not percent-encoded.
  onFile(publicFile(server.config.publicDir, encodeURI(path)) ?? path);
  return code;
}

/**
 * A `server.proxy` table that sends every path outside
 * {@link VITE_PATH_PREFIXES} and {@link OPEN_IN_EDITOR_PATH} to the Go
 * server at `target`, so the app is opened on Vite's port, unless `serves` says Vite has the file. Go asks the
 * same question of `/__gosolid/serves` before it forwards such a path, so a
 * request can't bounce between the servers. The Host header is kept, so Go
 * sees the address the browser used.
 *
 * Each request gets a new connection. The Go server restarts on every
 * change, and a kept-alive socket to the old process can look open until
 * the next write fails, more so through a forwarded port such as VS Code's
 * over SSH, so reusing one turns a restart into a failed request.
 *
 * A response Go cuts off is cut off for the client too. Vite's proxy only
 * pipes the body, which leaves the client waiting for the rest. `timeout` is
 * how long Go gets to send headers, {@link GO_PROXY_TIMEOUT} by default.
 */
export function goServerProxy(target: string, serves: (req: ModuleRequest) => boolean = () => false, timeout: number = GO_PROXY_TIMEOUT): Record<string, ProxyOptions> {
  const vite = VITE_PATH_PREFIXES.map((prefix) => prefix.slice(1).replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return {
    [`^/(?!${vite}|${OPEN_IN_EDITOR_PATH.slice(1)}(?:\\?|$))`]: {
      target,
      changeOrigin: false,
      xfwd: true,
      agent: new Agent({ keepAlive: false }),
      proxyTimeout: timeout,
      configure: (proxy) => {
        proxy.on("proxyRes", (proxyRes, _req, res) => {
          // A client can leave before Go sends headers. Its close event
          // has already fired, so there is no listener left to notify.
          if (clientGone(res)) {
            proxyRes.destroy();
            return;
          }
          // `proxyTimeout` is a socket idle timeout, so it would cut a quiet response.
          proxyRes.setTimeout(0);
          // HTTP/2 can report a cancelled stream as finished, so Vite skips cleanup.
          res.once("close", () => proxyRes.destroy());
          proxyRes.on("close", () => {
            if (!proxyRes.complete && !clientGone(res)) cutResponse(res);
          });
        });
      },
      // Returning the URL hands the request back to Vite.
      bypass: (req) => (fromGo.has(req) || serves(req) ? req.url : undefined),
    },
  };
}

function clientGone(res: ServerResponse | Http2ServerResponse): boolean {
  return res.destroyed || ("stream" in res && (res.stream.closed || res.stream.destroyed));
}

/** Ends `res` so its client sees a failed response rather than a short one. */
function cutResponse(res: ServerResponse | Http2ServerResponse): void {
  // Destroying an HTTP/2 response resets its stream with NO_ERROR.
  if ("stream" in res) res.stream.close(constants.NGHTTP2_INTERNAL_ERROR);
  else res.destroy();
}

// What the generated client entry, the transforms and most pages import.
const runtimeModules = ["@lunarhue/gosolid", "@lunarhue/gosolid/client", "@lunarhue/gosolid/data", "@lunarhue/gosolid/router"];

const escapeGlob = (path: string): string => path.replaceAll(/[()[\]{}!*?+@|\\]/g, "\\$&");

/**
 * The `optimizeDeps` the dev server needs to pre-bundle everything the first
 * page imports. The client entry is a virtual module, which Vite's
 * dependency scan doesn't follow, so without this it finds the app's imports
 * once a browser asks for them, bundles again and reloads the page while it
 * hydrates. `entries` has it scan the route files, and `clientEntry` when the
 * app has its own. `include` names the runtime, which no file of the app may
 * import. Modules the app doesn't have or excludes itself are left out, and
 * so is a runtime linked from outside `node_modules`: Vite serves that as
 * source, and a pre-bundled copy would go stale as it is edited.
 */
export function devOptimizeDeps(
  root: string,
  routesDir: string,
  clientEntry: string | undefined,
  exclude: readonly string[] = [],
): { readonly include: string[]; readonly entries: string[] } {
  const require = createRequire(resolve(root, "package.json"));
  const installed = (id: string): boolean => {
    if (exclude.some((name) => id === name || id.startsWith(`${name}/`))) return false;
    try {
      return require.resolve(id).split(sep).includes("node_modules");
    } catch {
      return false;
    }
  };
  return {
    include: runtimeModules.filter(installed),
    entries: [
      ...(clientEntry === undefined ? [] : [escapeGlob(toSlashes(clientEntry))]),
      `${escapeGlob(toSlashes(routesDir))}/**/{page,page.client,layout,error,not-found}.{ts,tsx}`,
    ],
  };
}

/** Settings for the dev endpoints under `/__gosolid/`. */
export interface DevEndpointsOptions {
  /**
   * The server entry, relative to the Vite root, or a virtual id the plugin
   * serves. `/__gosolid/ssr.js` answers 404 while the file doesn't exist.
   */
  readonly ssrEntry: string;
  /** Folders, relative to the Vite root, whose changes don't make a new revision: generated types and build output. */
  readonly ignore: readonly string[];
  /** Builds routes.json from the current routes. */
  readonly manifest: () => Promise<RouteManifest>;
  /**
   * Bundles ssr.js from the current sources: with `routes`, a sorted list of
   * route ids, only those routes and the not-found route, otherwise every
   * route.
   */
  readonly bundle: (routes?: readonly string[]) => Promise<string>;
  /** Lets `warm` build routes.json ahead of the first request. Set it when a Go server will ask for it. */
  readonly prebuild?: boolean;
  /** Whether an ssr.js the dev server built holds the text of the stylesheet `file`, an absolute path. */
  readonly inlined?: (file: string) => boolean;
  /** Whether Vite, not Go, answers a request for a file of the app. */
  readonly serves?: (req: ModuleRequest) => boolean;
  /** Rewrites `ssr.js:L:C` frames in `stack` using the in-memory dev source map, to paths from the app root unless `absolute`. */
  readonly symbolicate?: (stack: string, routes?: readonly string[], absolute?: boolean) => string;
}

/** What `installDevEndpoints` returns. */
export interface DevEndpoints {
  /** The current revision. Every change to a watched file makes a new one. */
  readonly rev: () => string;
  /** Starts a new revision, so the next request builds routes.json and ssr.js again. */
  readonly invalidate: () => void;
  /**
   * With `prebuild`, starts building routes.json for the current revision,
   * so Go's first request doesn't wait for it. ssr.js isn't built ahead,
   * since only Go's request says which routes it needs. A failed build isn't
   * kept, so the request that follows tries again.
   */
  readonly warm: () => void;
}

const goSourceFiles = new Set(["go.mod", "go.sum", "go.work", "go.work.sum"]);
const stylesheet = /\.(css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/;

/** Whether `file` is a stylesheet, ignoring any query. */
export const isStylesheet = (file: string): boolean => stylesheet.test(file.split("?")[0] ?? file);

/**
 * Whether a change to `file` leaves routes.json and ssr.js as they were, so
 * the dev server keeps its revision. Go sources never reach the bundle, and
 * Go restarts on its own when they change. Editing a `*.client` module
 * doesn't change the server bundle either. Nor does editing a plain
 * stylesheet, since the bundle links it by URL and Vite hot-updates its
 * contents, unless `inlined` says the bundle holds its text (a `?inline` or
 * `?raw` import). CSS modules always count, since their class names live in
 * the bundle. Adding or removing a file always counts, since an import of it
 * may now resolve differently. The `*.d.client.ts` files the plugin writes
 * hold only types, so they never count.
 */
export function keepsRevision(event: "add" | "change" | "unlink", file: string, inlined: (file: string) => boolean = () => false): boolean {
  const path = file.split("?")[0] ?? file;
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  if (name.endsWith(".go") || goSourceFiles.has(name) || name.endsWith(CLIENT_TYPES_SUFFIX)) return true;
  if (event !== "change") return false;
  if (/\.client\.[cm]?[jt]sx?$/.test(name)) return true;
  return isStylesheet(name) && !/\.module\.[^.]+$/.test(name) && !inlined(path);
}

const inside = (dir: string, file: string): boolean => {
  const rel = relative(dir, file);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * The route ids a `/__gosolid/ssr.js` request names in `route` query
 * parameters, sorted and each once, or undefined when it names none and
 * wants every route.
 */
export function requestedRoutes(url: string): readonly string[] | undefined {
  const query = url.indexOf("?");
  if (query === -1) return undefined;
  const ids = new URLSearchParams(url.slice(query + 1)).getAll("route");
  if (ids.length === 0) return undefined;
  const unique = [...new Set(ids)];
  unique.sort();
  return unique;
}

const readBody = (req: IncomingMessage, limit = 64 * 1024): Promise<string> =>
  new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("end", () => {
      resolveBody(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", rejectBody);
  });

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.end(`${JSON.stringify(body)}\n`);
}

/**
 * Adds the endpoints Go's dev mode talks to:
 *
 * - `GET /__gosolid/routes.json`: the live route table.
 * - `GET /__gosolid/ssr.js`: the server bundle, built on request and kept
 *   until a file changes. With `?route=<id>`, repeated for each route a
 *   render shows, it bundles only those routes and the not-found route,
 *   each set of routes built once per revision.
 * - `POST /__gosolid/server-ready`: sends browsers the
 *   `gosolid:server-restarted` HMR event and answers 204.
 * - `GET /__gosolid/serves?url=<path and query>`: 204 when Vite serves the
 *   file at that URL as a module or the path is {@link OPEN_IN_EDITOR_PATH},
 *   404 when the path is Go's.
 * - `GET /__gosolid/serves?public=<path>`: 204 when `public/` has a file at
 *   that path, 404 when it doesn't.
 * - `GET /__gosolid/public/<path>`: that file, as Vite serves it, or straight
 *   from disk when Vite can't find its name, such as `h#q.txt`. Go asks for
 *   it after its redirects, proxies and rewrites, so they apply in dev too.
 *
 * With a `base`, it also lets Go's dev error page, which doesn't know the
 * base, load `/@vite/client`.
 *
 * Each change to a watched file outside `ignore` starts a new revision and
 * sends browsers the `gosolid:source-changed` HMR event, unless
 * `keepsRevision` says the bundle can't have changed.
 *
 * Both GET endpoints carry the revision in `X-GoSolid-SSR-Rev` and `ETag`, and
 * answer 304 when `If-None-Match` names the current one.
 */
export function installDevEndpoints(server: ViteDevServer, options: DevEndpointsOptions): DevEndpoints {
  const root = server.config.root;
  const ignored = options.ignore.map((dir) => resolve(root, dir));
  // The boot time keeps a restarted Vite from reusing an old revision's ETag.
  const boot = Date.now().toString(36);
  let count = 0;
  const rev = (): string => `${boot}-${count}`;
  const cache = new Map<string, { readonly rev: string; readonly body: Promise<string> }>();

  const invalidate = (): void => {
    count += 1;
    // Every entry is for an older revision now.
    cache.clear();
  };
  const changed =
    (event: "add" | "change" | "unlink") =>
    (file: string): void => {
      if (keepsRevision(event, file, options.inlined) || ignored.some((dir) => inside(dir, file))) return;
      invalidate();
      server.ws.send({ type: "custom", event: SOURCE_CHANGED_EVENT, data: { file: relative(root, file).split(sep).join("/") } });
    };
  server.watcher.on("add", changed("add")).on("change", changed("change")).on("unlink", changed("unlink"));

  const cached = (key: string, at: string, make: () => Promise<string>): Promise<string> => {
    const hit = cache.get(key);
    if (hit?.rev === at) return hit.body;
    const body = make();
    cache.set(key, { rev: at, body });
    // A failed build is retried on the next request, not served from cache.
    body.catch(() => {
      if (cache.get(key)?.body === body) cache.delete(key);
    });
    return body;
  };

  const routes = (): Promise<string> => options.manifest().then(serializeRouteManifest);
  const hasEntry = (): boolean => options.ssrEntry.startsWith("virtual:") || existsSync(resolve(root, options.ssrEntry));
  // Starts a build nobody waits on yet. Its failure reaches whoever asks next.
  const prebuild = (key: string, at: string, make: () => Promise<string>): void => {
    cached(key, at, make).catch(() => undefined);
  };
  const warm = (): void => {
    if (options.prebuild !== true) return;
    const at = rev();
    prebuild("routes", at, routes);
  };

  const serve = async (req: IncomingMessage, res: ServerResponse, key: string, type: string, make: () => Promise<string>): Promise<void> => {
    const at = rev();
    const etag = `"${at}"`;
    res.setHeader("X-GoSolid-SSR-Rev", at);
    res.setHeader("ETag", etag);
    res.setHeader("Cache-Control", "no-cache");
    if (req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      res.end();
      return;
    }
    let body: string;
    try {
      body = await cached(key, at, make);
    } catch (error) {
      res.removeHeader("ETag");
      sendJson(res, 500, { error: errorMessage(error) });
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", type);
    res.end(req.method === "HEAD" ? undefined : body);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    const read = req.method === "GET" || req.method === "HEAD";
    if (read && path.startsWith(PUBLIC_PREFIX)) {
      const file = path.slice(PUBLIC_PREFIX.length - 1);
      const found = publicFile(server.config.publicDir, file);
      const name = found === undefined ? "" : decodeURIComponent(file);
      // Vite decodes with decodeURI, which keeps escapes such as %23, so it
      // never finds h#q.txt.
      const missedByVite = name !== "" && name !== decodeURI(file);
      if (found === undefined || (missedByVite && /\/\.|\\/.test(name))) {
        res.statusCode = 404;
        res.end();
        return true;
      }
      if (missedByVite) {
        const body = readFileSync(found);
        for (const [key, value] of Object.entries(server.config.server.headers ?? {})) if (value !== undefined) res.setHeader(key, value);
        // Go adds the Content-Type, by the same rules as in production.
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Content-Length", body.length);
        res.end(req.method === "HEAD" ? undefined : body);
        return true;
      }
      // Vite's own middleware serves it next, past the proxy to Go.
      req.url = withBase(server.config.base, file);
      fromGo.add(req);
      return false;
    }
    if (path === "/@vite/client") req.url = withBase(server.config.base, req.url ?? path);
    switch (path) {
      case "/__gosolid/routes.json":
        if (!read) break;
        await serve(req, res, "routes", "application/json; charset=utf-8", routes);
        return true;
      case "/__gosolid/ssr.js": {
        if (!read) break;
        if (!hasEntry()) {
          sendJson(res, 404, { error: `gosolid[GS406]: there is no server entry at ${options.ssrEntry}. Create it, or set ssrEntry in gosolid().` });
          return true;
        }
        const ids = requestedRoutes(req.url ?? "");
        const key = ids === undefined ? "ssr" : `ssr:${JSON.stringify(ids)}`;
        await serve(req, res, key, "text/javascript; charset=utf-8", () => options.bundle(ids));
        return true;
      }
      case "/__gosolid/serves": {
        if (!read) break;
        const query = new URLSearchParams((req.url ?? "").split("?")[1] ?? "");
        const shared = query.get("public");
        const found =
          shared === null
            ? query.get("url") === OPEN_IN_EDITOR_PATH || options.serves?.({ method: "GET", url: query.get("url") ?? "", headers: {} }) === true
            : publicFile(server.config.publicDir, shared) !== undefined;
        res.statusCode = found ? 204 : 404;
        res.setHeader("Cache-Control", "no-cache");
        res.end();
        return true;
      }
      case "/__gosolid/server-ready":
        if (req.method !== "POST") break;
        server.ws.send({ type: "custom", event: SERVER_RESTARTED_EVENT, data: { timestamp: Date.now() } });
        res.statusCode = 204;
        res.end();
        return true;
      case "/__gosolid/symbolicate": {
        if (req.method !== "POST") break;
        const raw = await readBody(req);
        let stack = raw;
        let routesArg: readonly string[] | undefined;
        try {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed === "object" && parsed !== null && "stack" in parsed && typeof parsed.stack === "string") {
            stack = parsed.stack;
            if ("routes" in parsed && Array.isArray(parsed.routes) && parsed.routes.every((r): r is string => typeof r === "string")) {
              routesArg = parsed.routes;
            }
          }
        } catch {
          // Treat non-JSON bodies as plain stack text.
        }
        const { symbolicate = (text: string) => text } = options;
        // Vite's error overlay links only absolute paths.
        sendJson(res, 200, { stack: symbolicate(stack, routesArg), overlay: symbolicate(stack, routesArg, true) });
        return true;
      }
      default:
        return false;
    }
    res.setHeader("Allow", path === "/__gosolid/server-ready" || path === "/__gosolid/symbolicate" ? "POST" : "GET, HEAD");
    sendJson(res, 405, { error: `gosolid[GS407]: ${path} doesn't take ${req.method ?? "this method"}.` });
    return true;
  };

  server.middlewares.use((req, res, next) => {
    handle(req, res).then((handled) => {
      if (!handled) next();
    }, next);
  });

  return { rev, invalidate, warm };
}

/** The HMR event the dev console module sends the dev server with each browser console message. */
export const CLIENT_LOG_EVENT = "gosolid:client-log";

/** The id the client entry imports the dev console module by. */
export const DEV_CONSOLE_ID = "virtual:gosolid/dev-console";

/** What `installDevConsole` needs from `import.meta.hot`. */
export interface DevConsoleHot {
  readonly send: (event: string, data: { level: string; message: string }) => void;
}

/** The parts of an `error` or `unhandledrejection` event `installDevConsole` reads. */
export interface DevConsoleEvent {
  readonly error?: unknown;
  readonly message?: string;
  readonly reason?: unknown;
}

/** What `installDevConsole` patches: `globalThis` in the browser. */
export interface DevConsoleScope {
  [guard: symbol]: unknown;
  console: Record<string, ((...args: unknown[]) => void) | undefined>;
  readonly addEventListener?: (type: string, listener: (event: DevConsoleEvent) => void) => void;
}

/**
 * Runs in the browser. Wraps `console.*` so every call still reaches
 * DevTools and is also sent to the dev server, and forwards uncaught errors
 * and unhandled rejections. A second run on the same scope does nothing.
 * It is sent to the browser as source text, so it must not reference
 * anything outside itself.
 */
export function installDevConsole(hot: DevConsoleHot | undefined, mode: true | "errors", scope: DevConsoleScope): void {
  const guard = Symbol.for("gosolid.devConsole");
  if (hot === undefined || scope[guard] === true) return;
  scope[guard] = true;
  const limit = 50;
  const plain = (value: unknown, depth: number, seen: readonly object[]): unknown => {
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "function") return `[Function ${value.name === "" ? "anonymous" : value.name}]`;
    if (typeof value === "symbol") return value.toString();
    if (typeof value !== "object" || value === null) return value;
    if (seen.includes(value)) return "[Circular]";
    if (value instanceof Error) return `${value.name}: ${value.message}`;
    if (depth >= 3) return Array.isArray(value) ? "[Array]" : "[Object]";
    const next = [...seen, value];
    if (Array.isArray(value)) return value.slice(0, limit).map((item) => plain(item, depth + 1, next));
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).slice(0, limit)) {
      try {
        const item: unknown = Reflect.get(value, key);
        out[key] = plain(item, depth + 1, next);
      } catch {
        out[key] = "[Unreadable]";
      }
    }
    return out;
  };
  const show = (value: unknown): string => {
    if (typeof value === "string") return value;
    if (value instanceof Error) {
      const head = `${value.name}: ${value.message}`;
      const stack = value.stack ?? "";
      return stack === "" ? head : stack.includes(head) ? stack : `${head}\n${stack}`;
    }
    if (typeof value !== "object" || value === null) return String(plain(value, 0, []));
    const tag = (value as { tagName?: unknown }).tagName;
    if (typeof tag === "string") return `<${tag.toLowerCase()}>`;
    try {
      return JSON.stringify(plain(value, 0, [])) ?? "";
    } catch {
      return Object.prototype.toString.call(value);
    }
  };
  let sending = false;
  const send = (level: string, args: readonly unknown[]): void => {
    // Something hot.send logs must not come back here.
    if (sending) return;
    sending = true;
    try {
      hot.send("gosolid:client-log", { level, message: args.map(show).join(" ") });
    } catch {
      // The socket is gone; DevTools still has the message.
    } finally {
      sending = false;
    }
  };
  const levels = mode === "errors" ? ["warn", "error"] : ["log", "info", "warn", "error"];
  for (const level of levels) {
    const original = scope.console[level];
    if (typeof original !== "function") continue;
    scope.console[level] = function (this: unknown, ...args: unknown[]) {
      original.apply(this, args);
      // Vite logs a failed hot.send as a "[vite]" error after send() has
      // returned. Forwarding it would fail and log again, forever.
      if (level === "error" && typeof args[0] === "string" && args[0].startsWith("[vite]")) return;
      send(level, args);
    };
  }
  scope.addEventListener?.("error", (event) => {
    send("error", [`Uncaught ${show(event.error ?? event.message)}`]);
  });
  scope.addEventListener?.("unhandledrejection", (event) => {
    send("error", [`Unhandled rejection: ${show(event.reason)}`]);
  });
}

/** The source of `virtual:gosolid/dev-console` for `mode`. */
export function devConsoleModule(mode: true | "errors"): string {
  return `(${installDevConsole.toString()})(import.meta.hot, ${JSON.stringify(mode)}, globalThis);\n`;
}

/** The id the client entry imports the dev stylesheet handoff module by. */
export const DEV_STYLES_ID = "virtual:gosolid/dev-styles";

/** An element `installDevStyles` reads or removes. */
export interface DevStylesElement {
  readonly getAttribute: (name: string) => string | null;
  readonly remove: () => void;
}

/** What `installDevStyles` reads and changes: `document` in the browser. */
export interface DevStylesDocument {
  readonly head: unknown;
  readonly querySelectorAll: (selector: string) => Iterable<DevStylesElement>;
}

/** `MutationObserver`, as far as `installDevStyles` uses it. */
export type DevStylesObserver = new (callback: () => void) => {
  readonly observe: (target: unknown, options: { childList: boolean }) => void;
  readonly disconnect: () => void;
};

/**
 * Runs in the browser. The server render links each stylesheet as
 * `<url>?direct` so the first paint is styled; once Vite's own
 * `<style data-vite-dev-id>` for the same file is in `<head>`, this removes
 * the link, so CSS hot updates aren't fighting a stale copy. Links without
 * `?direct`, or whose file Vite never injects, stay. It watches `<head>` until
 * no `?direct` link is left. `root` is the Vite root, which Vite's ids start
 * with, and `base` is what the links' URLs start with. It is sent to the
 * browser as source text, so it must not reference anything outside itself.
 */
export function installDevStyles(root: string, doc: DevStylesDocument | undefined, Observer: DevStylesObserver | undefined, base = "/"): void {
  if (doc === undefined) return;
  const idOf = (href: string): string | undefined => {
    if (!href.startsWith(base) || !href.endsWith("?direct")) return undefined;
    const path = href.slice(base.length - 1, -"?direct".length);
    if (!path.startsWith("/@fs/")) return root + path;
    const file = path.slice("/@fs".length);
    // /@fs/C:/app/x.css names C:/app/x.css.
    return /^\/[A-Za-z]:\//.test(file) ? file.slice(1) : file;
  };
  // Removes the links Vite has taken over and counts the rest.
  const sweep = (): number => {
    const injected = new Set<string | null>();
    for (const style of doc.querySelectorAll("style[data-vite-dev-id]")) injected.add(style.getAttribute("data-vite-dev-id"));
    let left = 0;
    for (const link of doc.querySelectorAll('link[rel="stylesheet"][href$="?direct"]')) {
      const id = idOf(link.getAttribute("href") ?? "");
      if (id === undefined) continue;
      if (injected.has(id)) link.remove();
      else left += 1;
    }
    return left;
  };
  if (sweep() === 0 || Observer === undefined) return;
  const observer = new Observer(() => {
    if (sweep() === 0) observer.disconnect();
  });
  observer.observe(doc.head, { childList: true });
}

/** The source of `virtual:gosolid/dev-styles` for the Vite root `root` and the dev server's `base`. */
export function devStylesModule(root: string, base = "/"): string {
  return `(${installDevStyles.toString()})(${JSON.stringify(root)}, globalThis.document, globalThis.MutationObserver, ${JSON.stringify(base)});\n`;
}

/**
 * A handler for `gosolid:client-log` that prints each message, formatted
 * with `formatBrowserLog`, through `logger`. Malformed messages are dropped.
 */
export function browserLogHandler(logger: Pick<Logger, "info" | "warn" | "error">, log: ResolvedLogOptions): (payload: unknown) => void {
  return (payload) => {
    const line = formatBrowserLog(payload, log);
    if (line !== undefined) logger[line.level](line.text);
  };
}

/** Prints what the dev console module sends over the HMR socket through the dev server's logger. */
export function installBrowserLog(server: ViteDevServer, log: ResolvedLogOptions): void {
  server.ws.on(CLIENT_LOG_EVENT, browserLogHandler(server.config.logger, log));
}

/** Runs a shell command and resolves with its exit code. */
export type RunCommand = (command: string, cwd: string) => Promise<number>;

const runShell: RunCommand = (command, cwd) =>
  new Promise((done, fail) => {
    const child = spawn(command, { cwd, shell: true, stdio: "inherit" });
    child.on("error", fail);
    child.on("close", (code) => done(code ?? 1));
  });

/** Settings for `createCodegenRunner`. */
export interface CodegenRunnerOptions {
  readonly command: string;
  readonly cwd: string;
  /** How long to wait for more changes before running, in milliseconds. Defaults to 100. */
  readonly delay?: number;
  /** Runs the command. Defaults to spawning it in a shell. */
  readonly run?: RunCommand;
  /** Hears a failed run. */
  readonly onError?: (message: string) => void;
}

/** What `createCodegenRunner` returns. */
export interface CodegenRunner {
  /** Asks for a run. Calls close together collapse into one run, and a call during a run queues one more after it. */
  readonly trigger: () => void;
  /** Resolves once no run is waiting or in progress. */
  readonly idle: () => Promise<void>;
  /** Cancels a run that hasn't started. */
  readonly close: () => void;
}

/** Runs a command after changes settle, never two at once. */
export function createCodegenRunner(options: CodegenRunnerOptions): CodegenRunner {
  const run = options.run ?? runShell;
  const delay = options.delay ?? 100;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let waiting: (() => void)[] = [];

  const settle = (): void => {
    if (timer !== undefined || running !== undefined) return;
    for (const done of waiting) done();
    waiting = [];
  };

  const start = (): void => {
    timer = undefined;
    if (running !== undefined) {
      again = true;
      return;
    }
    running = run(options.command, options.cwd).then(
      (code) => {
        if (code !== 0) options.onError?.(`gosolid[GS408]: "${options.command}" exited with code ${code}.`);
      },
      (error: unknown) => options.onError?.(`gosolid[GS408]: "${options.command}" failed: ${errorMessage(error)}`),
    );
    void running.then(() => {
      running = undefined;
      if (again) {
        again = false;
        start();
      } else {
        settle();
      }
    });
  };

  return {
    trigger() {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(start, delay);
    },
    idle() {
      if (timer === undefined && running === undefined) return Promise.resolve();
      return new Promise((done) => waiting.push(done));
    },
    close() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      again = false;
      settle();
    },
  };
}

const globChars = /[*?[\]{}]/;

/** A regular expression for a glob with `**`, `*`, `?` and `{a,b}`, matched against a `/` path. */
export function globToRegExp(glob: string): RegExp {
  let out = "";
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const char = glob.charAt(i);
    if (char === "*" && glob.charAt(i + 1) === "*") {
      const slash = glob.charAt(i + 2) === "/";
      out += slash ? "(?:.*/)?" : ".*";
      i += slash ? 2 : 1;
    } else if (char === "*") out += "[^/]*";
    else if (char === "?") out += "[^/]";
    else if (char === "{") {
      braces += 1;
      out += "(?:";
    } else if (char === "}" && braces > 0) {
      braces -= 1;
      out += ")";
    } else if (char === "," && braces > 0) out += "|";
    else out += char.replace(/[.+^$|()[\]\\/{}]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

const toSlashes = (path: string): string => path.split(sep).join("/");

/** Which files a `watch` setting covers, and the folders to watch for them. */
export interface CodegenWatch {
  readonly dirs: readonly string[];
  readonly matches: (file: string) => boolean;
}

/**
 * Turns a `watch` setting into absolute folders to watch and a test for
 * changed files. Entries are globs (`**`, `*`, `?`, `{a,b}`) or folders,
 * which stand for every `.go` file under them, relative to `root`.
 */
export function codegenWatch(root: string, watch: string | readonly string[] = "**/*.go"): CodegenWatch {
  const entries = typeof watch === "string" ? [watch] : watch;
  const tests = entries.map((entry) => {
    const segments = toSlashes(entry).split("/");
    const firstGlob = segments.findIndex((segment) => globChars.test(segment));
    if (firstGlob === -1) {
      const dir = resolve(root, entry);
      return { dir, matches: (file: string) => file.endsWith(".go") && inside(dir, file) };
    }
    const dir = resolve(root, segments.slice(0, firstGlob).join("/"));
    const pattern = globToRegExp(segments.slice(firstGlob).join("/"));
    return { dir, matches: (file: string) => inside(dir, file) && pattern.test(toSlashes(relative(dir, file))) };
  });
  return {
    dirs: [...new Set(tests.map((test) => test.dir))],
    matches: (file) => tests.some((test) => test.matches(resolve(root, file))),
  };
}
