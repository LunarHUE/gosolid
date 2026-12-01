import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { ProxyOptions, ViteDevServer } from "vite";
import { serializeRouteManifest, type RouteManifest } from "./manifest.js";

/** The HMR event the dev server sends browsers when Go reports it has restarted. */
export const SERVER_RESTARTED_EVENT = "solidgo:server-restarted";

/**
 * The paths the Vite dev server answers itself. When Go is in front, its dev
 * proxy forwards these same paths to Vite (`devProxyPrefixes` in
 * go/solidgo/devproxy.go), plus `/__solidgo/`, so keep the two lists in step.
 */
export const VITE_PATH_PREFIXES: readonly string[] = ["/@vite/", "/@fs/", "/@id/", "/src/", "/node_modules/", "/_client/", "/__solidgo/"];

/**
 * A `server.proxy` table that sends every path outside
 * {@link VITE_PATH_PREFIXES} to the Go server at `target`, so the app is
 * opened on Vite's port. The two path sets don't overlap, so a request can't
 * bounce between the servers. The Host header is kept, so Go sees the
 * address the browser used.
 */
export function goServerProxy(target: string): Record<string, ProxyOptions> {
  const vite = VITE_PATH_PREFIXES.map((prefix) => prefix.slice(1).replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return { [`^/(?!${vite})`]: { target, changeOrigin: false, xfwd: true } };
}

/** Settings for the dev endpoints under `/__solidgo/`. */
export interface DevEndpointsOptions {
  /** The server entry, relative to the Vite root. `/__solidgo/ssr.js` answers 404 while it doesn't exist. */
  readonly ssrEntry: string;
  /** Folders, relative to the Vite root, whose changes don't make a new revision: generated types and build output. */
  readonly ignore: readonly string[];
  /** Builds routes.json from the current routes. */
  readonly manifest: () => Promise<RouteManifest>;
  /** Bundles ssr.js from the current sources. */
  readonly bundle: () => Promise<string>;
}

/** What `installDevEndpoints` returns. */
export interface DevEndpoints {
  /** The current revision. Every change to a watched file makes a new one. */
  readonly rev: () => string;
  /** Starts a new revision, so the next request builds routes.json and ssr.js again. */
  readonly invalidate: () => void;
}

const inside = (dir: string, file: string): boolean => {
  const rel = relative(dir, file);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.end(`${JSON.stringify(body)}\n`);
}

/**
 * Adds the endpoints Go's dev mode talks to:
 *
 * - `GET /__solidgo/routes.json`: the live route table.
 * - `GET /__solidgo/ssr.js`: the server bundle, built on request and kept
 *   until a file changes.
 * - `POST /__solidgo/server-ready`: sends browsers the
 *   `solidgo:server-restarted` HMR event and answers 204.
 *
 * Both GET endpoints carry the revision in `X-SolidGo-SSR-Rev` and `ETag`, and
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
  };
  const changed = (file: string): void => {
    if (!ignored.some((dir) => inside(dir, file))) invalidate();
  };
  server.watcher.on("add", changed).on("change", changed).on("unlink", changed);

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

  const serve = async (req: IncomingMessage, res: ServerResponse, key: string, type: string, make: () => Promise<string>): Promise<void> => {
    const at = rev();
    const etag = `"${at}"`;
    res.setHeader("X-SolidGo-SSR-Rev", at);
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
    const path = (req.url ?? "").split("?")[0];
    const read = req.method === "GET" || req.method === "HEAD";
    switch (path) {
      case "/__solidgo/routes.json":
        if (!read) break;
        await serve(req, res, "routes", "application/json; charset=utf-8", async () => serializeRouteManifest(await options.manifest()));
        return true;
      case "/__solidgo/ssr.js":
        if (!read) break;
        if (!existsSync(resolve(root, options.ssrEntry))) {
          sendJson(res, 404, { error: `solidgo: there is no server entry at ${options.ssrEntry}. Create it, or set ssrEntry in solidgo().` });
          return true;
        }
        await serve(req, res, "ssr", "text/javascript; charset=utf-8", options.bundle);
        return true;
      case "/__solidgo/server-ready":
        if (req.method !== "POST") break;
        server.ws.send({ type: "custom", event: SERVER_RESTARTED_EVENT, data: { timestamp: Date.now() } });
        res.statusCode = 204;
        res.end();
        return true;
      default:
        return false;
    }
    res.setHeader("Allow", path === "/__solidgo/server-ready" ? "POST" : "GET, HEAD");
    sendJson(res, 405, { error: `solidgo: ${path} doesn't take ${req.method ?? "this method"}.` });
    return true;
  };

  server.middlewares.use((req, res, next) => {
    handle(req, res).then((handled) => {
      if (!handled) next();
    }, next);
  });

  return { rev, invalidate };
}

/** Runs Go codegen from the dev server when Go files change. */
export interface CodegenOptions {
  /** The shell command to run, from the Vite root. Defaults to `solidgo gen`. */
  readonly command?: string;
  /**
   * The Go files to watch, relative to the Vite root: globs such as
   * `../**\/*.go`, or folders, which stand for every `.go` file under them.
   * Defaults to `**\/*.go`.
   */
  readonly watch?: string | readonly string[];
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

/** Runs the codegen command after changes settle, never two at once. */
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
        if (code !== 0) options.onError?.(`solidgo: "${options.command}" exited with code ${code}.`);
      },
      (error: unknown) => options.onError?.(`solidgo: "${options.command}" failed: ${errorMessage(error)}`),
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

/** Which files a codegen `watch` setting covers, and the folders to watch for them. */
export interface CodegenWatch {
  readonly dirs: readonly string[];
  readonly matches: (file: string) => boolean;
}

/** Turns a codegen `watch` setting into absolute folders to watch and a test for changed files. */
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

/** Runs the codegen command from the dev server: once at startup, then when a watched Go file changes. */
export function installCodegen(server: ViteDevServer, options: CodegenOptions, run?: RunCommand): CodegenRunner {
  const root = server.config.root;
  const watch = codegenWatch(root, options.watch);
  const runner = createCodegenRunner({
    command: options.command ?? "solidgo gen",
    cwd: root,
    ...(run === undefined ? {} : { run }),
    onError: (message) => server.config.logger.error(message),
  });
  server.watcher.add([...watch.dirs]);
  const changed = (file: string): void => {
    if (watch.matches(file)) runner.trigger();
  };
  server.watcher.on("add", changed).on("change", changed).on("unlink", changed);
  server.httpServer?.once("close", runner.close);
  runner.trigger();
  return runner;
}
